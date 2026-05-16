const LISTS = {
  favorites: {
    activeId: "favoritesActive",
    lockedId: "favoritesLocked",
    countId: "favoritesCount",
    hintId: "favoritesHint",
  },
  prediction: {
    activeId: "predictionActive",
    lockedId: "predictionLocked",
    countId: "predictionCount",
    hintId: "predictionHint",
  },
};

let profile = new URLSearchParams(location.search).get("profile")
  || localStorage.getItem("esc-profile")
  || "user1";
profile = normalizeProfile(profile);
let activeRankView = normalizeRankView(localStorage.getItem("esc-rank-view"));
let model = null;
let saveBusy = false;
let dragState = null;
let modalParticipantId = null;

const entryTemplate = document.getElementById("entryTemplate");
const syncLine = document.getElementById("syncLine");

function $(id) {
  return document.getElementById(id);
}

function normalizeProfile(value) {
  return value === "user2" ? "user2" : "user1";
}

function normalizeRankView(value) {
  return LISTS[value] ? value : "favorites";
}

function participantMap() {
  return new Map(model.contest.participants.map((item) => [item.id, item]));
}

function participant(id) {
  return participantMap().get(id);
}

function countryName(item) {
  return item?.country_ru || item?.country || "";
}

function activeShow() {
  return model.contest.shows[0];
}

function currentIndex() {
  return Number(model.shared.current_index ?? -1);
}

function statusFor(id) {
  const index = model.active_order.indexOf(id);
  const current = currentIndex();
  if (current >= model.active_order.length && model.active_order.length > 0) {
    return { className: "done", label: "выступили", index };
  }
  if (index < current) return { className: "done", label: "выступили", index };
  if (index === current) return { className: "current", label: "сейчас", index };
  return { className: "future", label: "ждёт", index };
}

function availableIds() {
  const current = currentIndex();
  if (current < 0) return new Set();
  if (current >= model.active_order.length) return new Set(model.active_order);
  return new Set(model.active_order.slice(0, current + 1));
}

async function apiGet(path) {
  const response = await fetch(path, { cache: "no-store" });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

async function apiPost(path, payload) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text);
  }
  return response.json();
}

function setSync(text, mode = "idle") {
  syncLine.textContent = text;
  syncLine.dataset.mode = mode;
}

async function fetchState({ silent = false } = {}) {
  if (dragState || document.activeElement?.matches("textarea, input")) return;
  try {
    const data = await apiGet(`/api/state?profile=${encodeURIComponent(profile)}`);
    model = data;
    localStorage.setItem("esc-profile", profile);
    render();
    if (!silent) setSync("Состояние загружено", "ok");
  } catch (error) {
    setSync("Нет связи с локальным сервером", "error");
    console.error(error);
  }
}

function render() {
  if (!model) return;
  profile = normalizeProfile(model.profile || profile);
  renderProfile();
  renderRankTabs();
  renderStage();
  renderRankings();
  renderLineup();
  if (modalParticipantId) renderCountryModal(modalParticipantId);
}

function renderProfile() {
  document.querySelectorAll("[data-profile]").forEach((button) => {
    const id = button.dataset.profile;
    button.classList.toggle("is-active", id === profile);
    button.textContent = model.profiles?.[id] || button.dataset.defaultLabel || id;
  });
  $("displayName").value = model.user.display_name || "";
  $("headerProfileName").textContent = model.user.display_name || model.profiles?.[profile] || "";
}

function renderRankTabs() {
  $("rankGrid").dataset.activeView = activeRankView;
  document.querySelectorAll("[data-rank-view]").forEach((button) => {
    const isActive = button.dataset.rankView === activeRankView;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-selected", String(isActive));
  });
}

function renderStage() {
  const order = model.active_order;
  const current = currentIndex();
  const show = activeShow();
  const stage = $("stageNow");
  delete stage.dataset.participantId;
  stage.removeAttribute("tabindex");
  stage.removeAttribute("aria-label");

  if (!order.length) {
    stage.innerHTML = `
      <p class="eyebrow">${escapeHtml(show?.title || "Шоу")}</p>
      <h2 class="now-title">Порядок не заполнен</h2>
      <p class="now-song">Для выбранного шоу нет сохраненного списка выступлений.</p>
    `;
  } else if (current < 0) {
    const first = participant(order[0]);
    stage.dataset.participantId = first.id;
    stage.tabIndex = 0;
    stage.setAttribute("aria-label", `Открыть карточку: ${countryName(first)}`);
    stage.innerHTML = `
      <p class="eyebrow">${escapeHtml(show?.title || "Шоу")} · до начала</p>
      <div class="now-flag">${first.flag}</div>
      <h2 class="now-title">Первой будет ${escapeHtml(countryName(first))}</h2>
      <p class="now-song">${escapeHtml(first.artist)} · ${escapeHtml(first.song)}</p>
      <button class="stage-hint" data-action="open-lineup" type="button">Нажмите, чтобы открыть исходный порядок</button>
    `;
  } else if (current >= order.length) {
    stage.innerHTML = `
      <p class="eyebrow">${escapeHtml(show?.title || "Шоу")}</p>
      <h2 class="now-title">Все выступили</h2>
      <p class="now-song">Можно спокойно дотянуть оба рейтинга и сравнить результаты.</p>
      <button class="stage-hint" data-action="open-lineup" type="button">Нажмите, чтобы открыть исходный порядок</button>
    `;
  } else {
    const item = participant(order[current]);
    stage.dataset.participantId = item.id;
    stage.tabIndex = 0;
    stage.setAttribute("aria-label", `Открыть карточку: ${countryName(item)}`);
    stage.innerHTML = `
      <p class="eyebrow">${escapeHtml(show?.title || "Шоу")} · номер ${current + 1} из ${order.length}</p>
      <div class="now-flag">${item.flag}</div>
      <h2 class="now-title">${escapeHtml(countryName(item))}</h2>
      <p class="now-song">${escapeHtml(item.artist)} · ${escapeHtml(item.song)}</p>
      <button class="stage-hint" data-action="open-lineup" type="button">Нажмите, чтобы открыть исходный порядок</button>
    `;
  }

  const done = Math.min(Math.max(current, 0), order.length);
  const currentLabel = current >= 0 && current < order.length ? `, сейчас #${current + 1}` : "";
  $("prevEntry").disabled = current <= -1 || !order.length;
  $("nextEntry").disabled = current >= order.length || !order.length;
  setSync(`Общее состояние: выступили ${done}/${order.length}${currentLabel}. Автосинхронизация каждые 2 сек.`);
}

function renderRankings() {
  for (const [kind, config] of Object.entries(LISTS)) {
    const active = $(config.activeId);
    const locked = $(config.lockedId);
    const hint = $(config.hintId);
    const allowed = availableIds();
    const ranked = model.user.lists[kind] || [];
    const activeOrder = ranked.filter((id) => allowed.has(id));
    const lockedOrder = model.active_order.filter((id) => !allowed.has(id));

    active.innerHTML = "";
    locked.innerHTML = "";
    activeOrder.forEach((id, index) => {
      active.appendChild(createEntryCard(id, index + 1, kind, true));
    });
    lockedOrder.forEach((id, index) => {
      locked.appendChild(createEntryCard(id, index + 1, kind, false));
    });

    $(config.countId).textContent = `${activeOrder.length}/${model.active_order.length}`;
    hint.textContent = activeOrder.length
      ? ""
      : "Когда начнется первое выступление, карточки появятся здесь. Будущие страны пока заблокированы, чтобы не смешивать ожидание с оценкой.";
  }
}

function createEntryCard(id, rank, kind, movable) {
  const item = participant(id);
  const status = statusFor(id);
  const node = entryTemplate.content.firstElementChild.cloneNode(true);
  node.dataset.id = id;
  node.dataset.kind = kind;
  node.dataset.movable = movable ? "true" : "false";
  node.classList.toggle("is-current", status.className === "current");
  node.classList.toggle("is-locked", !movable);
  node.querySelector(".rank-badge").textContent = movable ? rank : `#${status.index + 1}`;
  node.querySelector(".flag").textContent = item.flag;
  node.querySelector("h3").textContent = countryName(item);
  node.querySelector(".song-line").textContent = `${item.artist} · ${item.song}`;
  const tag = node.querySelector(".status-tag");
  tag.textContent = status.label;
  tag.classList.add(status.className);
  if (!movable) {
    node.querySelectorAll(".move-buttons button").forEach((button) => {
      button.disabled = true;
    });
  }
  return node;
}

function renderLineup() {
  $("lineupCount").textContent = model.active_order.length;
  const list = $("lineupList");
  list.innerHTML = "";
  model.active_order.forEach((id, index) => {
    const item = participant(id);
    const status = statusFor(id);
    const row = document.createElement("div");
    row.className = `lineup-item ${status.className === "current" ? "is-current" : ""} ${status.className === "done" ? "is-done" : ""}`;
    row.innerHTML = `
      <div class="lineup-number">${String(index + 1).padStart(2, "0")}</div>
      <div class="flag">${item.flag}</div>
      <div>
        <h3>${escapeHtml(countryName(item))}</h3>
        <p class="song-line">${escapeHtml(item.artist)} · ${escapeHtml(item.song)}</p>
      </div>
      <span class="status-tag ${status.className}">${status.label}</span>
    `;
    list.appendChild(row);
  });
}

function activeVisibleOrder(kind) {
  return [...$(LISTS[kind].activeId).querySelectorAll(".entry-card")]
    .map((card) => card.dataset.id);
}

async function saveList(kind, order) {
  const allowed = availableIds();
  const activePart = order.filter((id) => allowed.has(id));
  const futurePart = model.active_order.filter((id) => !allowed.has(id));
  const fullOrder = [...activePart, ...futurePart];
  model.user.lists[kind] = fullOrder;
  renderRankings();
  saveBusy = true;
  setSync("Сохраняю рейтинг...", "saving");
  try {
    model = await apiPost("/api/list", {
      profile,
      kind,
      order: fullOrder,
    });
    setSync(`Сохранено ${new Date().toLocaleTimeString()}`, "ok");
  } catch (error) {
    console.error(error);
    setSync("Не удалось сохранить рейтинг", "error");
  } finally {
    saveBusy = false;
    render();
  }
}

async function updateShared(nextIndex) {
  setSync("Обновляю текущую страну для всех...", "saving");
  try {
    model = await apiPost("/api/shared", {
      profile,
      current_index: nextIndex,
    });
    render();
  } catch (error) {
    console.error(error);
    setSync("Не удалось обновить текущую страну", "error");
  }
}

async function saveDisplayName() {
  const displayName = $("displayName").value.trim();
  try {
    model = await apiPost("/api/profile", { profile, display_name: displayName });
    render();
  } catch (error) {
    console.error(error);
    setSync("Не удалось сохранить имя", "error");
  }
}

async function saveNote(id, note) {
  setSync("Сохраняю заметку...", "saving");
  try {
    await apiPost("/api/note", {
      profile,
      participant_id: id,
      note,
    });
    model.user.notes[id] = note;
    setSync(`Заметка сохранена ${new Date().toLocaleTimeString()}`, "ok");
  } catch (error) {
    console.error(error);
    setSync("Не удалось сохранить заметку", "error");
  }
}

function openCountryModal(id) {
  modalParticipantId = id;
  renderCountryModal(id);
  $("countryModal").hidden = false;
  document.body.classList.add("modal-open");
}

function closeCountryModal() {
  modalParticipantId = null;
  $("countryModal").hidden = true;
  if ($("lineupModal").hidden) {
    document.body.classList.remove("modal-open");
  }
}

function openLineupModal() {
  $("lineupModal").hidden = false;
  document.body.classList.add("modal-open");
}

function closeLineupModal() {
  $("lineupModal").hidden = true;
  if ($("countryModal").hidden) {
    document.body.classList.remove("modal-open");
  }
}

function renderCountryModal(id) {
  const item = participant(id);
  if (!item) return;
  const status = statusFor(id);
  const image = $("modalImage");
  const photo = $("modalPhoto");
  const photoUrl = `/photos/${item.id}.webp`;
  const fallbackPhotoUrl = item.photo_url || "";
  const samePhoto = image.dataset.src === photoUrl;

  photo.dataset.fallback = `${item.flag} ${item.artist}`;
  photo.dataset.hasImage = samePhoto && !image.hidden ? "true" : "false";
  if (!samePhoto) {
    image.hidden = true;
    image.dataset.src = photoUrl;
    image.onload = () => {
      image.hidden = false;
      photo.dataset.hasImage = "true";
    };
    image.onerror = () => {
      if (fallbackPhotoUrl && image.src !== fallbackPhotoUrl) {
        image.src = fallbackPhotoUrl;
        image.dataset.src = fallbackPhotoUrl;
        return;
      }
      image.hidden = true;
      photo.dataset.hasImage = "false";
    };
    image.src = photoUrl;
  }

  $("modalMeta").textContent = `#${status.index + 1} · ${status.label}`;
  $("modalCountry").textContent = `${item.flag} ${countryName(item)}`;
  $("modalSong").textContent = `${item.artist} · ${item.song}`;
  $("modalLyricsLanguages").textContent = item.lyrics_languages?.length
    ? item.lyrics_languages.map(lyricsLanguageLabel).join(", ")
    : "не указано";
  renderModalVideos(item);
  $("modalNote").value = model.user.notes[id] || "";
  $("modalNote").dataset.id = id;
}

function renderModalVideos(item) {
  const container = $("modalVideos");
  container.innerHTML = "";
  for (const video of (item.videos || []).slice(0, 1)) {
    const link = document.createElement("a");
    link.href = video.watch_url || video.embed_url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = videoTitle(video.title);
    container.appendChild(link);
  }
  if (!container.children.length) {
    const empty = document.createElement("span");
    empty.className = "muted";
    empty.textContent = "Официальные видео не указаны.";
    container.appendChild(empty);
  }

  const official = $("modalOfficialUrl");
  official.href = item.official_url || "#";
  official.hidden = !item.official_url;
}

function lyricsLanguageLabel(language) {
  const labels = {
    Albanian: "албанский",
    Croatian: "хорватский",
    Finnish: "финский",
    Montenegrin: "черногорский",
    English: "английский",
    Italian: "итальянский",
    French: "французский",
    German: "немецкий",
    Greek: "греческий",
    Portuguese: "португальский",
    Romanian: "румынский",
    Serbian: "сербский",
    Ukrainian: "украинский",
    Latvian: "латышский",
    Lithuanian: "литовский",
    Danish: "датский",
    Maltese: "мальтийский",
    Norwegian: "норвежский",
    Spanish: "испанский",
    Hebrew: "иврит",
    Latin: "латынь",
    Azerbaijani: "азербайджанский",
    Cypriot: "кипрский диалект",
  };
  return String(language)
    .split(/\s*,\s*|\s*&\s*/)
    .filter(Boolean)
    .map((part) => labels[part] || part)
    .join(", ");
}

function videoTitle(title) {
  if (title === "Official Preview Video") return "Официальное видео";
  if (title === "National Final Performance") return "Выступление в нацотборе";
  return title || "Видео";
}

function moveCard(kind, id, direction) {
  const order = activeVisibleOrder(kind);
  const index = order.indexOf(id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= order.length) return;
  [order[index], order[next]] = [order[next], order[index]];
  saveList(kind, order);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

document.addEventListener("click", (event) => {
  const profileButton = event.target.closest("[data-profile]");
  if (profileButton) {
    profile = normalizeProfile(profileButton.dataset.profile);
    const url = new URL(location.href);
    url.searchParams.set("profile", profile);
    history.replaceState(null, "", url);
    fetchState();
    return;
  }

  const rankViewButton = event.target.closest("[data-rank-view]");
  if (rankViewButton) {
    activeRankView = normalizeRankView(rankViewButton.dataset.rankView);
    localStorage.setItem("esc-rank-view", activeRankView);
    renderRankTabs();
    return;
  }

  const actionButton = event.target.closest("[data-action]");
  if (actionButton) {
    if (actionButton.dataset.action === "close-modal") {
      closeCountryModal();
      return;
    }
    if (actionButton.dataset.action === "close-lineup") {
      closeLineupModal();
      return;
    }
    if (actionButton.dataset.action === "open-lineup") {
      openLineupModal();
      return;
    }
    const card = actionButton.closest(".entry-card");
    if (card && card.dataset.movable === "true") {
      const direction = actionButton.dataset.action === "up" ? -1 : 1;
      moveCard(card.dataset.kind, card.dataset.id, direction);
      return;
    }
    return;
  }

  const stage = event.target.closest("#stageNow");
  if (stage) {
    const id = stage.dataset.participantId;
    if (id) openCountryModal(id);
    return;
  }

  const card = event.target.closest(".entry-card");
  if (card && !event.target.closest("button, textarea")) {
    openCountryModal(card.dataset.id);
  }
});

document.addEventListener("focusin", (event) => {
  if (event.target.matches('[data-field="note"], #modalNote')) {
    event.target.dataset.before = event.target.value;
  }
});

document.addEventListener("change", (event) => {
  if (event.target.matches('[data-field="note"], #modalNote')) {
    const note = event.target.value;
    const before = event.target.dataset.before || "";
    if (note !== before) {
      model.user.notes[event.target.dataset.id] = note;
      saveNote(event.target.dataset.id, note);
    }
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("countryModal").hidden) {
    closeCountryModal();
  } else if (event.key === "Escape" && !$("lineupModal").hidden) {
    closeLineupModal();
  } else if ((event.key === "Enter" || event.key === " ") && event.target === $("stageNow")) {
    const id = event.target.dataset.participantId;
    if (id) {
      event.preventDefault();
      openCountryModal(id);
    }
  }
});

document.addEventListener("pointerdown", (event) => {
  const handle = event.target.closest(".drag-handle");
  if (!handle) return;
  const card = handle.closest(".entry-card");
  if (!card || card.dataset.movable !== "true") return;
  const container = card.parentElement;
  dragState = {
    card,
    container,
    kind: card.dataset.kind,
    pointerId: event.pointerId,
    startOrder: activeVisibleOrder(card.dataset.kind),
    dropTarget: null,
  };
  card.classList.add("is-dragging");
  container.classList.add("is-sorting");
  handle.setPointerCapture(event.pointerId);
  event.preventDefault();
});

document.addEventListener("pointermove", (event) => {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  const { card, container } = dragState;
  const siblings = [...container.querySelectorAll('.entry-card[data-movable="true"]:not(.is-dragging)')];
  if (dragState.dropTarget) {
    dragState.dropTarget.classList.remove("is-drop-target");
  }
  const next = siblings.find((item) => {
    const rect = item.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2;
  });
  if (next) {
    next.classList.add("is-drop-target");
    dragState.dropTarget = next;
    container.insertBefore(card, next);
  } else {
    dragState.dropTarget = null;
    container.appendChild(card);
  }
});

document.addEventListener("pointerup", (event) => {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  const { card, kind, startOrder } = dragState;
  card.classList.remove("is-dragging");
  dragState.container.classList.remove("is-sorting");
  if (dragState.dropTarget) {
    dragState.dropTarget.classList.remove("is-drop-target");
  }
  const nextOrder = activeVisibleOrder(kind);
  dragState = null;
  if (JSON.stringify(startOrder) !== JSON.stringify(nextOrder)) {
    saveList(kind, nextOrder);
  } else {
    renderRankings();
  }
});

$("prevEntry").addEventListener("click", () => updateShared(currentIndex() - 1));
$("nextEntry").addEventListener("click", () => updateShared(currentIndex() + 1));
$("displayName").addEventListener("change", saveDisplayName);

fetchState().then(() => {
  window.setInterval(() => {
    if (!saveBusy && !document.hidden) fetchState({ silent: true });
  }, 2000);
});
