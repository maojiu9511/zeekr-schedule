(function () {
  "use strict";

  var ROOMS = [
    { id: "7X", label: "7X", name: "极氪 7X" },
    { id: "8X", label: "8X", name: "极氪 8X" },
    { id: "9X", label: "9X", name: "极氪 9X" },
    { id: "猎装", label: "猎装", name: "极氪猎装" },
    { id: "009", label: "009", name: "极氪 009" }
  ];
  var ROOM_BY_ID = {};
  ROOMS.forEach(function (room) { ROOM_BY_ID[room.id] = room; });

  var SLOT_ORDER = ["第1场", "第2场", "第3场", "第4场", "第5场", "第6场"];
  var ROLES = [["time", "直播时间"], ["car", "直播车型"], ["anchor", "主播"]];
  var WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  var FETCH_INTERVAL_MS = 60000;
  var STALE_HOURS = 48;
  var LIVE_STALE_MINUTES = 20;
  var STORAGE_ROOM_KEY = "zeekr_schedule_monitor_room";

  var state = {
    schedule: null,
    status: null,
    overrides: [],
    live: null,
    room: "7X",
    weekStart: null,
    today: "",
    followCurrentWeek: true,
    loaded: false,
    loading: false,
    fetchError: false,
    dataSignature: "",
    signature: "",
    lastFetchText: ""
  };

  var el = {};
  var toastTimer = null;

  // -------------------------------------------------------------------------
  // 小工具
  // -------------------------------------------------------------------------
  function byId(id) { return document.getElementById(id); }
  function pad2(n) { return n < 10 ? "0" + n : String(n); }
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch];
    });
  }
  function toISO(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }
  function parseISO(text) {
    var m = String(text || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3]);
  }
  function mondayOf(d) {
    var x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var day = (x.getDay() + 6) % 7;
    x.setDate(x.getDate() - day);
    return x;
  }
  function addDays(d, days) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
  }
  function bjNow() {
    var n = new Date();
    return new Date(n.getTime() + (n.getTimezoneOffset() + 480) * 60000);
  }
  function todayISO() { return toISO(bjNow()); }
  function fmtShort(d) { return d.slice(5).replace("-", "/"); }
  function weekdayOf(d) {
    var dt = parseISO(d);
    return dt ? WEEKDAYS[dt.getDay()] : "";
  }
  function weekDates() {
    var out = [];
    for (var i = 0; i < 7; i++) out.push(toISO(addDays(state.weekStart, i)));
    return out;
  }
  function clockOf(now) { return pad2(now.getHours()) + ":" + pad2(now.getMinutes()); }
  function safeGetRoom() {
    try {
      var saved = localStorage.getItem(STORAGE_ROOM_KEY);
      return saved && ROOM_BY_ID[saved] ? saved : "7X";
    } catch (e) {
      return "7X";
    }
  }
  function safeSetRoom(room) {
    try { localStorage.setItem(STORAGE_ROOM_KEY, room); } catch (e) { /* ignore */ }
  }
  function showToast(message) {
    if (!el.toast) return;
    el.toast.textContent = message;
    el.toast.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove("show"); }, 2600);
  }

  // -------------------------------------------------------------------------
  // 时间解析
  // -------------------------------------------------------------------------
  function parseTimeRange(text) {
    var m = String(text || "").match(/^(\d{1,2}):(\d{2})\s*[-~—–至]\s*(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    var sh = +m[1], sm = +m[2], eh = +m[3], em = +m[4];
    if (sh > 24 || eh > 24 || sm > 59 || em > 59) return null;
    return { start: sh * 60 + sm, end: eh * 60 + em };
  }
  function startTimeText(info) {
    if (!info || !info.time) return "";
    var m = String(info.time).match(/^(\d{1,2}:\d{2})/);
    return m ? m[1] : "";
  }
  function roomDay(roomId, date) {
    return state.schedule && state.schedule[roomId] && state.schedule[roomId][date]
      ? state.schedule[roomId][date]
      : null;
  }
  function sessionInfo(roomId, date, slot) {
    var day = roomDay(roomId, date);
    return day && day[slot] && typeof day[slot] === "object" ? day[slot] : null;
  }

  function stampText(value) {
    var d = new Date(value || "");
    if (isNaN(d.getTime())) return "";
    return pad2(d.getMonth() + 1) + "/" + pad2(d.getDate()) + " " +
      pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }

  function liveFresh() {
    if (!state.live) return false;
    var t = Date.parse(state.live.updatedAt || "");
    if (isNaN(t)) return false;
    return (Date.now() - t) <= LIVE_STALE_MINUTES * 60000;
  }

  function liveEntryFor(roomId) {
    if (!state.live || !state.live.rooms) return null;
    return state.live.rooms[roomId] || null;
  }

  function liveRoomEntry(roomId) {
    return liveFresh() ? liveEntryFor(roomId) : null;
  }

  function liveStateText(stateName) {
    switch (stateName) {
      case "Live": return "直播中";
      case "Offline": return "未开播";
      case "Stalled": return "画面卡住";
      case "Verify": return "需验证";
      case "Login": return "需登录";
      case "Conflict": return "需继续";
      case "Error": return "页面异常";
      case "Loading": return "检测中";
      case "Unknown": return "检测中";
      case "Unconfigured": return "未设置";
      default: return "未开播";
    }
  }

  function liveStateClass(stateName) {
    if (stateName === "Verify" || stateName === "Login" || stateName === "Conflict") return "warning";
    if (stateName === "Error" || stateName === "Stalled") return "error";
    if (stateName === "Loading" || stateName === "Unknown") return "waiting";
    return "offline";
  }

  function liveStatusFromEntry(entry) {
    if (!entry) return null;
    var sched = entry.schedule;
    var deviation = sched && sched.deviation ? sched.deviation : "";
    var label = sched && sched.label ? sched.label : "";
    if (entry.isLive === true) {
      if ((deviation === "early" || deviation === "late") && label) {
        return { text: label, cls: deviation, live: true };
      }
      return { text: "直播中", cls: "live", live: true };
    }
    if (deviation === "late" && label) return { text: label, cls: "late", live: false };
    if (deviation === "waiting") return { text: "待开播", cls: "waiting", live: false };
    return { text: liveStateText(entry.state), cls: liveStateClass(entry.state), live: false };
  }

  function liveChip(roomLabel, statusText, cls, title) {
    return '<span class="live-chip ' + esc(cls) + '" title="' + esc(title) + '">' +
      '<span class="live-chip-room">' + esc(roomLabel) + "</span>" +
      '<span class="live-chip-state">' + esc(statusText) + "</span></span>";
  }

  function overrideRecords() {
    return Array.isArray(state.overrides) ? state.overrides : [];
  }
  function overrideKey(roomId, date, slot) {
    return roomId + "|" + date + "|" + slot;
  }
  function buildOverrideMap() {
    var map = {};
    overrideRecords().forEach(function (rec) {
      if (!rec || !rec.room || !rec.date || !rec.slot) return;
      map[overrideKey(rec.room, rec.date, rec.slot)] = rec;
    });
    return map;
  }
  function hasOverrideField(rec, field) {
    if (!rec || rec.canceled) return false;
    if (Array.isArray(rec.changed) && rec.changed.indexOf(field) !== -1) return true;
    var orig = rec.original || {};
    var upd = rec.updated || {};
    return !!orig[field] && !!upd[field] && orig[field] !== upd[field];
  }
  function overrideCellTitle(rec, field, normalTitle) {
    if (!rec) return normalTitle;
    var orig = rec.original || {};
    var parts = [];
    if (rec.canceled) {
      parts.push("临时停播");
      if (orig.time) parts.push("原定 " + orig.time);
      if (orig.anchor) parts.push("原主播 " + orig.anchor);
    } else if (hasOverrideField(rec, field)) {
      parts.push("临时调整");
      if (field === "time" && orig.time) parts.push("原时间 " + orig.time);
      if (field === "anchor" && orig.anchor) parts.push("原主播 " + orig.anchor);
    } else {
      return normalTitle;
    }
    if (rec.reason) parts.push("原因：" + rec.reason);
    return parts.join(" · ");
  }

  function findLive(roomId, now) {
    var day = roomDay(roomId, state.today);
    if (!day) return null;
    var nowMin = now.getHours() * 60 + now.getMinutes();
    for (var i = 0; i < SLOT_ORDER.length; i++) {
      var slot = SLOT_ORDER[i];
      var info = day[slot];
      if (!info) continue;
      var rng = parseTimeRange(info.time);
      if (!rng) continue;
      var end = rng.end;
      if (end <= rng.start) end += 1440;
      if (nowMin >= rng.start && nowMin < end) {
        return { slot: slot, info: info, end: end };
      }
    }
    return null;
  }

  function findNext(roomId, now) {
    if (!state.schedule || !state.schedule[roomId]) return null;
    var dates = Object.keys(state.schedule[roomId]).sort();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    for (var i = 0; i < dates.length; i++) {
      var d = dates[i];
      if (d < state.today) continue;
      var day = state.schedule[roomId][d];
      if (!day || typeof day !== "object") continue;
      var candidate = null;
      for (var j = 0; j < SLOT_ORDER.length; j++) {
        var slot = SLOT_ORDER[j];
        var info = day[slot];
        if (!info) continue;
        var rng = parseTimeRange(info.time);
        if (!rng) continue;
        if (d === state.today && rng.start <= nowMin) continue;
        if (!candidate || rng.start < candidate.start) {
          candidate = { date: d, slot: slot, info: info, start: rng.start };
        }
      }
      if (candidate) return candidate;
    }
    return null;
  }

  function countdownText(dateStr, startMin) {
    var now = bjNow();
    var diff = Math.round((dateStart(dateStr, startMin) - now) / 60000);
    if (diff <= 0) return "即将开播";
    if (diff < 60) return diff + " 分钟后";
    if (diff < 1440) {
      var hours = Math.round((diff / 60) * 10) / 10;
      return hours + " 小时后";
    }
    return Math.round(diff / 1440) + " 天后";
  }

  function dateStart(dateStr, startMin) {
    var parts = dateStr.split("-");
    return new Date(+parts[0], +parts[1] - 1, +parts[2], Math.floor(startMin / 60), startMin % 60);
  }

  // -------------------------------------------------------------------------
  // 渲染
  // -------------------------------------------------------------------------
  function renderTabs() {
    if (!el.sheetBar) return;
    var scrollLeft = el.sheetBar.scrollLeft;
    el.sheetBar.innerHTML = ROOMS.map(function (room, index) {
      var active = room.id === state.room;
      return '<button class="sheet-tab' + (active ? " active" : "") +
        '" type="button" role="tab" id="room-tab-' + index +
        '" data-room="' + esc(room.id) + '" aria-selected="' + (active ? "true" : "false") +
        '" aria-controls="room-tables" title="' + esc(room.name) + '">' +
        esc(room.label) + "</button>";
    }).join("");
    el.sheetBar.scrollLeft = scrollLeft;
    var activeIndex = 0;
    for (var i = 0; i < ROOMS.length; i++) if (ROOMS[i].id === state.room) activeIndex = i;
    if (el.roomTables) el.roomTables.setAttribute("aria-labelledby", "room-tab-" + activeIndex);
  }

  function renderOverrideBanner() {
    if (!el.overrideBanner || !el.overrideList) return;
    var records = overrideRecords().filter(function (rec) {
      return !!(rec && rec.room && rec.date && rec.slot);
    }).slice();
    if (!records.length) {
      el.overrideBanner.hidden = true;
      el.overrideList.innerHTML = "";
      if (el.overrideCount) el.overrideCount.textContent = "";
      return;
    }
    var roomOrder = {};
    ROOMS.forEach(function (room, index) { roomOrder[room.id] = index; });
    function slotIndex(slot) {
      var m = String(slot || "").match(/\d+/);
      return m ? +m[0] : 0;
    }
    records.sort(function (a, b) {
      if (a.date !== b.date) return String(a.date).localeCompare(String(b.date));
      var ao = Object.prototype.hasOwnProperty.call(roomOrder, a.room) ? roomOrder[a.room] : 999;
      var bo = Object.prototype.hasOwnProperty.call(roomOrder, b.room) ? roomOrder[b.room] : 999;
      if (ao !== bo) return ao - bo;
      return slotIndex(a.slot) - slotIndex(b.slot);
    });
    var html = records.map(function (rec) {
      var room = ROOM_BY_ID[rec.room] || { label: rec.room };
      var orig = rec.original || {};
      var upd = rec.updated || {};
      var changes = [];
      if (rec.canceled) {
        changes.push("临时停播 · 原定 " + (orig.time || "待定"));
      } else {
        if (hasOverrideField(rec, "time")) {
          changes.push((orig.time || "待定") + " → " + (upd.time || "待定"));
        }
        if (hasOverrideField(rec, "anchor")) {
          changes.push("主播 " + (orig.anchor || "待定") + " → " + (upd.anchor || "待定"));
        }
        if (!changes.length) changes.push("临时调整");
      }
      return '<span class="override-item">' +
        '<span class="override-room">' + esc(room.label) + "</span>" +
        '<span class="override-when">' + esc(fmtShort(rec.date) + " " + rec.slot) + "</span>" +
        '<span class="override-change">' + esc(changes.join(" · ")) + "</span>" +
        (rec.reason ? '<span class="override-reason">原因：' + esc(rec.reason) + "</span>" : "") +
        "</span>";
    }).join("");
    if (el.overrideCount) el.overrideCount.textContent = records.length + " 项";
    el.overrideList.innerHTML = html;
    el.overrideBanner.hidden = false;
  }

  function renderLiveStatus() {
    if (!el.liveStatus) return;
    if (!state.live || !state.live.rooms) {
      el.liveStatus.hidden = true;
      return;
    }
    var fresh = liveFresh();
    el.liveStatus.hidden = false;
    if (el.liveStatusBadge) {
      el.liveStatusBadge.textContent = fresh ? "监看已接入" : "监看状态已过期";
      el.liveStatusBadge.classList.toggle("stale", !fresh);
    }
    if (el.liveStatusUpdated) {
      el.liveStatusUpdated.textContent = "状态更新 " +
        (stampText(state.live.updatedAt) || "—") +
        (fresh ? "" : " · 请检查直播监看和同步任务");
    }
    var rooms = state.live.rooms || {};
    var html = ROOMS.map(function (room) {
      if (room.id === "009") {
        return liveChip(room.label, "未接入监看", "unmonitored", room.name + " · 未接入直播监看");
      }
      var entry = rooms[room.id];
      if (!entry) return liveChip(room.label, "暂无数据", "offline", room.name + " · 暂无直播监看状态");
      var status = liveStatusFromEntry(entry);
      var title = room.name + " · " + status.text;
      var sched = entry.schedule;
      if (sched && sched.start) {
        title += " · " + (sched.slot || "") + " " + sched.start + "–" + sched.end;
      }
      if (entry.checkedAt) title += " · 检测于 " + stampText(entry.checkedAt);
      var cls = status.cls + (fresh ? "" : " stale");
      return liveChip(room.label, status.text, cls, title);
    }).join("");
    el.liveStatusList.innerHTML = html;
  }

  function renderReminder() {
    if (!el.remindList) return;
    if (!state.schedule) {
      el.remindList.innerHTML = '<div class="remind-empty">' +
        (state.fetchError ? "暂时读取不到排班" : "正在读取排班…") + "</div>";
      return;
    }
    var now = bjNow();
    var html = ROOMS.map(function (room) {
      var live = findLive(room.id, now);
      var next = live ? null : findNext(room.id, now);
      var liveEntry = liveRoomEntry(room.id);
      var title = room.name;
      if (live) {
        var status = null;
        if (liveEntry) {
          var sched = liveEntry.schedule;
          var matches = !sched || (sched.date === state.today && sched.slot === live.slot);
          if (matches) {
            status = liveStatusFromEntry(liveEntry);
          } else {
            status = {
              text: liveEntry.isLive === true ? "直播中" : liveStateText(liveEntry.state),
              cls: liveEntry.isLive === true ? "live" : liveStateClass(liveEntry.state),
              live: liveEntry.isLive === true
            };
          }
        }
        var itemClass = "hero-remind-item";
        var timeClass = "hero-remind-time";
        if (status && status.cls === "late") {
          itemClass += " is-late";
          timeClass += " is-late";
        } else if (status && status.cls === "early") {
          itemClass += " is-live";
          timeClass += " is-early";
        } else if (!status || status.live) {
          itemClass += " is-live";
          timeClass += " is-live";
        } else {
          itemClass += " is-warning";
          timeClass += " is-warning";
        }
        var liveText = status && status.text ? status.text : "直播中";
        title += " · " + live.slot + " " + live.info.time +
          " · " + (live.info.anchor || "主播待定") + " · " + liveText;
        return '<div class="' + itemClass + '" title="' + esc(title) + '">' +
          '<span class="hero-remind-room">' + esc(room.label) + "</span>" +
          '<div class="hero-remind-info">' +
            '<span class="hero-remind-slot">' + esc(live.slot + " " + startTimeText(live.info)) + "</span>" +
            '<span class="hero-remind-name' + (live.info.anchor ? "" : " off") + '">' +
              esc(live.info.anchor || "待定") + "</span>" +
          "</div>" +
          '<span class="' + timeClass + '">' + esc(liveText) + "</span>" +
          "</div>";
      }
      if (next) {
        var early = liveEntry && liveEntry.isLive === true && liveEntry.schedule &&
          liveEntry.schedule.date === next.date && liveEntry.schedule.slot === next.slot &&
          liveEntry.schedule.deviation === "early";
        var earlyLabel = early ? (liveEntry.schedule.label || "提前开播") : "";
        var nextItemClass = early ? "hero-remind-item is-live" : "hero-remind-item";
        var nextTimeClass = early ? "hero-remind-time is-early" : "hero-remind-time";
        var nextTimeText = early ? earlyLabel : countdownText(next.date, next.start);
        title += " · " + next.date + " " + next.slot + " " + next.info.time +
          " · " + (next.info.anchor || "主播待定");
        if (early) title += " · " + earlyLabel;
        var label = next.date === state.today ? "" : fmtShort(next.date) + " ";
        return '<div class="' + nextItemClass + '" title="' + esc(title) + '">' +
          '<span class="hero-remind-room">' + esc(room.label) + "</span>" +
          '<div class="hero-remind-info">' +
            '<span class="hero-remind-slot">' + esc(label + next.slot + " " + startTimeText(next.info)) + "</span>" +
            '<span class="hero-remind-name' + (next.info.anchor ? "" : " off") + '">' +
              esc(next.info.anchor || "待定") + "</span>" +
          "</div>" +
          '<span class="' + nextTimeClass + '">' + esc(nextTimeText) + "</span>" +
          "</div>";
      }
      return '<div class="hero-remind-item" title="' + esc(title + " · 暂无排班") + '">' +
        '<span class="hero-remind-room">' + esc(room.label) + "</span>" +
        '<div class="hero-remind-info">' +
          '<span class="hero-remind-slot">暂无排班</span>' +
          '<span class="hero-remind-name off">暂无数据</span>' +
        "</div>" +
        '<span class="hero-remind-time">—</span>' +
        "</div>";
    }).join("");
    el.remindList.innerHTML = html;
  }

  function renderStats(roomId) {
    var data = (state.schedule && state.schedule[roomId]) || {};
    var dates = weekDates();
    var counts = {};
    var pending = 0;
    var total = 0;
    dates.forEach(function (d) {
      var day = data[d];
      if (!day || typeof day !== "object") return;
      SLOT_ORDER.forEach(function (slot) {
        var info = day[slot];
        if (!info) return;
        total++;
        var anchor = String(info.anchor || "").trim();
        if (anchor) counts[anchor] = (counts[anchor] || 0) + 1;
        else pending++;
      });
    });
    if (!total) {
      return '<div class="stats"><span class="chip muted">本周暂无排班</span></div>';
    }
    var names = Object.keys(counts).sort(function (a, b) {
      if (counts[b] !== counts[a]) return counts[b] - counts[a];
      return a.localeCompare(b, "zh-CN");
    });
    var chips = names.map(function (name) {
      return '<span class="chip">主播 <b>' + esc(name) + "</b> × " + counts[name] + " 场</span>";
    });
    if (pending) chips.push('<span class="chip pending">待定 × ' + pending + " 场</span>");
    return '<div class="stats"><span class="stats-kicker">本周主播</span>' + chips.join("") + "</div>";
  }

  function buildRoomTable(roomId) {
    var data = (state.schedule && state.schedule[roomId]) || {};
    var dates = weekDates();
    var omap = buildOverrideMap();
    var header = dates.map(function (d) {
      var today = d === state.today;
      return '<th scope="col" class="date-col' + (today ? " today" : "") + '" data-date="' + d + '">' +
        '<span class="d-date">' + esc(fmtShort(d)) + "</span>" +
        '<span class="d-week">' + esc(weekdayOf(d)) + "</span>" +
        "</th>";
    }).join("");
    var leftRows = [];
    var rightRows = [];
    SLOT_ORDER.forEach(function (slot) {
      ROLES.forEach(function (role, roleIndex) {
        var key = role[0];
        var label = role[1];
        var cells = dates.map(function (d) {
          var day = data[d];
          var entry = day && day[slot];
          var rec = omap[overrideKey(roomId, d, slot)] || null;
          var original = rec && rec.original ? rec.original : null;
          var canceled = !!(rec && rec.canceled);
          var temporary = !!(rec && !canceled && hasOverrideField(rec, key));
          var value = canceled && original ? original[key] : (entry ? entry[key] : "");
          var cellClass = "cell";
          var content;
          var titleText;
          if (canceled) {
            if (key === "time") {
              cellClass += " time canceled";
              content = "临时停播";
            } else {
              cellClass += " canceled-meta";
              content = value ? esc(value) : "—";
            }
            titleText = overrideCellTitle(rec, key, "未排班");
          } else if (!entry) {
            cellClass += " empty";
            content = '<span class="dot">·</span>';
            titleText = "未排班";
          } else if (key === "time") {
            cellClass += " time";
            content = value ? esc(value) : "待定";
            if (!value) cellClass += " pending";
            if (temporary) cellClass += " temp";
            titleText = overrideCellTitle(rec, key, value || "待定");
          } else if (value) {
            cellClass += " " + key;
            if (temporary) cellClass += " temp";
            content = esc(value);
            titleText = overrideCellTitle(rec, key, value);
          } else {
            cellClass += " pending";
            if (temporary) cellClass += " temp";
            content = "待定";
            titleText = overrideCellTitle(rec, key, "待定");
          }
          return '<td class="' + cellClass + '" data-date="' + d + '" title="' +
            esc(titleText) + '">' + content + "</td>";
        }).join("");
        var left =
          '<td class="slot-col">' +
            (roleIndex === 0 ? '<span class="slot-badge">' + esc(slot) + "</span>" : "") +
          "</td>" +
          '<td class="role-col">' + esc(label) + "</td>";
        leftRows.push("<tr>" + left + "</tr>");
        rightRows.push("<tr>" + cells + "</tr>");
      });
    });
    var room = ROOM_BY_ID[roomId] || { name: roomId };
    return '<div class="room-table" data-room="' + esc(roomId) + '">' +
      '<div class="schedule-wrap">' +
        '<div class="left-panel">' +
          '<table class="left-table">' +
            '<thead><tr><th class="slot-col" scope="col">场次</th><th class="role-col" scope="col">角色</th></tr></thead>' +
            "<tbody>" + leftRows.join("") + "</tbody>" +
          "</table>" +
        "</div>" +
        '<div class="right-scroll">' +
          '<table class="right-table" aria-label="' + esc(room.name) + '排班">' +
            "<thead><tr>" + header + "</tr></thead>" +
            "<tbody>" + rightRows.join("") + "</tbody>" +
          "</table>" +
        "</div>" +
      "</div>" +
    "</div>";
  }

  function updateWeekControls() {
    var dates = weekDates();
    if (el.weekLabel) el.weekLabel.textContent = fmtShort(dates[0]) + " ~ " + fmtShort(dates[6]);
    var currentMonday = toISO(mondayOf(bjNow()));
    if (el.btnThisWeek) el.btnThisWeek.hidden = toISO(state.weekStart) === currentMonday;
  }

  function scrollToToday() {
    var scroller = document.querySelector(".right-scroll");
    if (!scroller) return;
    var th = scroller.querySelector("th.date-col.today");
    if (!th) {
      scroller.scrollLeft = 0;
      return;
    }
    var scrollerRect = scroller.getBoundingClientRect();
    var thRect = th.getBoundingClientRect();
    var delta = thRect.left - scrollerRect.left - (scroller.clientWidth - thRect.width) / 2;
    if (delta > 0) scroller.scrollLeft += delta;
    else scroller.scrollLeft = 0;
  }

  function renderSchedule() {
    if (!el.roomTables) return;
    updateWeekControls();
    if (!state.schedule) {
      el.statsWrap.innerHTML = "";
      return;
    }
    el.statsWrap.innerHTML = renderStats(state.room);
    el.roomTables.innerHTML = buildRoomTable(state.room);
    scrollToToday();
  }

  function parseUpdatedAt() {
    if (!state.status) return NaN;
    if (state.status.updatedAtIso) {
      var t = Date.parse(state.status.updatedAtIso);
      if (!isNaN(t)) return t;
    }
    var m = String(state.status.updatedAt || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 8 * 3600000;
    return NaN;
  }

  function renderFreshness() {
    if (!el.updatedAt) return;
    var status = state.status;
    if (status && status.updatedAt) {
      el.updatedAt.textContent = status.updatedAt;
      el.updatedAt.title = "后台每 5 分钟读取企业微信排班表；排班或临时调整有变化时，这个时间会更新。";
    } else {
      el.updatedAt.textContent = "—";
      el.updatedAt.removeAttribute("title");
    }
    if (!el.staleBadge) return;
    var ts = parseUpdatedAt();
    if (isNaN(ts)) {
      el.staleBadge.hidden = true;
      return;
    }
    var ageHours = (Date.now() - ts) / 3600000;
    if (ageHours > STALE_HOURS) {
      var days = Math.floor(ageHours / 24);
      el.staleBadge.textContent = "数据 " + days + " 天未变化";
      el.staleBadge.title = "排班表一直没有新变化。网页仍会自动检查；如果实际已经更新，请检查本机同步任务和微信登录态。";
      el.staleBadge.hidden = false;
    } else {
      el.staleBadge.hidden = true;
    }
    var interval = status && status.syncIntervalMinutes ? Number(status.syncIntervalMinutes) : 5;
    if (el.syncInterval && interval > 0) {
      el.syncInterval.textContent = "后台同步：每 " + interval + " 分钟";
    }
  }

  function renderSyncState() {
    if (!el.syncDot || !el.syncState) return;
    var dot = el.syncDot;
    var text = el.syncState;
    dot.className = "status-dot";
    if (state.loading) {
      dot.classList.add("loading");
      text.textContent = state.loaded ? "正在刷新数据…" : "正在连接数据源…";
    } else if (state.fetchError) {
      dot.classList.add("error");
      text.textContent = state.loaded ? "读取失败，显示上次数据" : "暂时无法读取排班数据";
    } else if (state.lastFetchText) {
      text.textContent = "页面已检查 " + state.lastFetchText;
    } else {
      dot.classList.add("loading");
      text.textContent = "正在连接数据源…";
    }
  }

  function renderErrorState() {
    if (!el.roomTables) return;
    el.statsWrap.innerHTML = "";
    el.roomTables.innerHTML = '<div class="empty-state-wrap"><div class="empty-state">' +
      "<b>暂时读取不到排班</b>请确认网络正常，然后点击重新加载。" +
      '<br><button class="retry-btn" type="button" data-action="retry">重新加载</button>' +
      "</div></div>";
  }

  function renderAll() {
    if (!state.loaded) return;
    renderTabs();
    renderFreshness();
    renderOverrideBanner();
    renderLiveStatus();
    renderReminder();
    renderSchedule();
    renderSyncState();
  }

  // -------------------------------------------------------------------------
  // 数据加载
  // -------------------------------------------------------------------------
  function fetchJSON(path) {
    return fetch(path + "?t=" + Date.now(), {
      cache: "no-store",
      headers: { "Accept": "application/json" }
    }).then(function (response) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    });
  }

  function validateSchedule(data) {
    if (!data || typeof data !== "object") return false;
    for (var i = 0; i < ROOMS.length; i++) {
      var room = data[ROOMS[i].id];
      if (room && typeof room === "object") return true;
    }
    return false;
  }

  function setRefreshButton(loading) {
    if (!el.btnRefresh) return;
    el.btnRefresh.disabled = loading;
    el.btnRefresh.classList.toggle("loading", loading);
    if (el.btnRefreshText) el.btnRefreshText.textContent = loading ? "刷新中" : "刷新数据";
  }

  function loadData(manual) {
    if (state.loading) {
      if (manual) showToast("正在读取中，请稍候…");
      return Promise.resolve(false);
    }
    state.loading = true;
    if (manual) setRefreshButton(true);
    renderSyncState();
    var hadData = state.loaded;
    var oldSignature = state.signature;
    var oldDataSignature = state.dataSignature;

    return Promise.all([
      fetchJSON("schedule.json"),
      fetchJSON("status.json").catch(function () { return null; }),
      fetchJSON("overrides.json").catch(function () { return null; }),
      fetchJSON("live_status.json").catch(function () { return null; })
    ]).then(function (results) {
      var schedule = results[0];
      var status = results[1];
      var overridesData = results[2];
      var liveData = results[3];
      var overrides = overridesData && Array.isArray(overridesData.overrides)
        ? overridesData.overrides
        : [];
      if (!validateSchedule(schedule)) throw new Error("schedule.json 格式不正确");
      var scheduleSignature = JSON.stringify(schedule);
      var overrideSignature = JSON.stringify(overrides);
      if (liveData && typeof liveData === "object") state.live = liveData;
      var liveSignature = JSON.stringify(state.live || null);
      var fullSignature = scheduleSignature + "|" +
        JSON.stringify(status || state.status || null) + "|" + overrideSignature + "|" + liveSignature;
      var changed = fullSignature !== oldSignature;
      var dataChanged = scheduleSignature !== oldDataSignature;

      state.schedule = schedule;
      state.overrides = overrides;
      if (status && typeof status === "object") state.status = status;
      state.loaded = true;
      state.fetchError = false;
      state.loading = false;
      state.dataSignature = scheduleSignature;
      state.signature = fullSignature;
      state.lastFetchText = clockOf(bjNow());
      if (changed) renderAll();
      else {
        renderSyncState();
        renderFreshness();
        renderLiveStatus();
        renderReminder();
      }
      if (manual) {
        setRefreshButton(false);
        showToast(changed ? "已更新到最新排班" : "已是最新数据");
      } else if (dataChanged && hadData) {
        showToast("排班已更新");
      }
      return changed;
    }).catch(function (error) {
      state.loading = false;
      state.fetchError = true;
      if (manual) setRefreshButton(false);
      renderSyncState();
      if (!hadData) {
        renderTabs();
        renderFreshness();
        renderReminder();
        renderErrorState();
        updateWeekControls();
      }
      if (manual) showToast("刷新失败，请检查网络后重试");
      if (window.console && console.warn) console.warn("排班数据读取失败", error);
      return false;
    });
  }

  // -------------------------------------------------------------------------
  // 交互
  // -------------------------------------------------------------------------
  function shiftWeek(delta) {
    state.weekStart = addDays(state.weekStart, delta * 7);
    state.followCurrentWeek = toISO(state.weekStart) === toISO(mondayOf(bjNow()));
    state.today = todayISO();
    if (state.loaded) renderSchedule();
    else updateWeekControls();
  }

  function bindEvents() {
    el.btnPrevWeek.addEventListener("click", function () { shiftWeek(-1); });
    el.btnNextWeek.addEventListener("click", function () { shiftWeek(1); });
    el.btnThisWeek.addEventListener("click", function () {
      state.weekStart = mondayOf(bjNow());
      state.followCurrentWeek = true;
      state.today = todayISO();
      if (state.loaded) renderSchedule();
      else updateWeekControls();
    });
    el.btnRefresh.addEventListener("click", function () { loadData(true); });
    el.sheetBar.addEventListener("click", function (event) {
      var tab = event.target.closest(".sheet-tab");
      if (!tab) return;
      var room = tab.getAttribute("data-room");
      if (!room || !ROOM_BY_ID[room] || room === state.room) return;
      state.room = room;
      safeSetRoom(room);
      renderTabs();
      if (state.loaded) renderSchedule();
    });
    el.sheetBar.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      var current = event.target.closest(".sheet-tab");
      if (!current) return;
      var index = 0;
      for (var i = 0; i < ROOMS.length; i++) if (ROOMS[i].id === state.room) index = i;
      index = (index + (event.key === "ArrowRight" ? 1 : -1) + ROOMS.length) % ROOMS.length;
      var next = ROOMS[index];
      state.room = next.id;
      safeSetRoom(next.id);
      renderTabs();
      if (state.loaded) renderSchedule();
      var focusTab = el.sheetBar.querySelector(".sheet-tab.active");
      if (focusTab) focusTab.focus();
      event.preventDefault();
    });
    el.roomTables.addEventListener("click", function (event) {
      if (event.target.closest('[data-action="retry"]')) loadData(true);
    });
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) return;
      tickClock();
      loadData(false);
    });
  }

  function tickClock() {
    var now = bjNow();
    var today = toISO(now);
    if (today !== state.today) {
      state.today = today;
      if (state.followCurrentWeek) state.weekStart = mondayOf(now);
      if (state.loaded) {
        renderSchedule();
        renderFreshness();
      }
    }
    if (state.loaded) {
      renderLiveStatus();
      renderReminder();
    }
  }

  function boot() {
    el = {
      heroSub: byId("hero-sub"),
      btnRefresh: byId("btn-refresh"),
      btnRefreshText: byId("btn-refresh-text"),
      remindList: byId("remind-list"),
      overrideBanner: byId("override-banner"),
      overrideCount: byId("override-count"),
      overrideList: byId("override-list"),
      liveStatus: byId("live-status"),
      liveStatusBadge: byId("live-status-badge"),
      liveStatusList: byId("live-status-list"),
      liveStatusUpdated: byId("live-status-updated"),
      syncDot: byId("sync-dot"),
      syncState: byId("sync-state"),
      syncInterval: byId("sync-interval"),
      updatedAt: byId("updated-at"),
      staleBadge: byId("stale-badge"),
      weekLabel: byId("week-label"),
      btnPrevWeek: byId("btn-prev-week"),
      btnNextWeek: byId("btn-next-week"),
      btnThisWeek: byId("btn-this-week"),
      sheetBar: byId("sheet-bar"),
      statsWrap: byId("stats-wrap"),
      roomTables: byId("room-tables"),
      toast: byId("toast")
    };

    state.room = safeGetRoom();
    state.weekStart = mondayOf(bjNow());
    state.today = todayISO();

    renderTabs();
    updateWeekControls();
    renderSyncState();
    bindEvents();
    loadData(false);

    setInterval(function () {
      if (!document.hidden) loadData(false);
    }, FETCH_INTERVAL_MS);
    setInterval(tickClock, 30000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
