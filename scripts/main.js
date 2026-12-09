/**
 * Crew Roster — track the soldiers travelling with the party.
 * Foundry VTT v13+ (ApplicationV2).
 */

const MODULE_ID = "crew-roster";
const FALLBACK_IMG = `modules/${MODULE_ID}/assets/soldier.svg`;
const DRAG_TYPE = "CrewSoldier";

// Bright, distinct colours for soldiers without an image (dark figure stays readable on all of them).
const PALETTE = [
  "#e6194b", "#3cb44b", "#ffe119", "#4363d8", "#f58231", "#42d4f4",
  "#f032e6", "#bfef45", "#fabed4", "#469990", "#dcbeff", "#c98a3e",
  "#fffac8", "#e07070", "#aaffc3", "#a9a9f5", "#ffd8b1", "#9ec7e0"
];

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/* -------------------------------------------- */
/*  Data helpers                                */
/* -------------------------------------------- */

function getRoster() {
  const data = game.settings.get(MODULE_ID, "roster");
  return foundry.utils.deepClone(data?.soldiers ?? []);
}

async function saveRoster(soldiers) {
  await game.settings.set(MODULE_ID, "roster", { soldiers });
}

function getSoldier(id) {
  return getRoster().find(s => s.id === id);
}

async function updateSoldier(id, changes) {
  const soldiers = getRoster();
  const soldier = soldiers.find(s => s.id === id);
  if (!soldier) return;
  Object.assign(soldier, changes);
  await saveRoster(soldiers);
}

function isNamed(s) {
  return !!s.name?.trim();
}

function displayName(s) {
  return isNamed(s) ? s.name.trim() : `Soldier #${s.number}`;
}

function soldierColor(s) {
  return PALETTE[(Math.max(1, s.number) - 1) % PALETTE.length];
}

function escapeHTML(str) {
  return String(str ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
}

/** Actors that belong to players (the PCs soldiers can be assigned to). */
function playerCharacters() {
  return game.actors
    .filter(a => a.hasPlayerOwner || a.type === "character")
    .filter(a => !a.getFlag(MODULE_ID, "soldierId"))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function requireGM() {
  if (game.user.isGM) return true;
  ui.notifications.warn("Only the GM can change the crew roster.");
  return false;
}

async function addSoldiers(entries) {
  const soldiers = getRoster();
  let next = soldiers.reduce((max, s) => Math.max(max, s.number ?? 0), 0) + 1;
  for (const entry of entries) {
    soldiers.push({
      id: foundry.utils.randomID(),
      number: next++,
      name: entry.name ?? "",
      description: "",
      assignedTo: null,
      img: "",
      dead: false,
      actorId: null
    });
  }
  await saveRoster(soldiers);
}

async function killSoldier(id, { announce = true } = {}) {
  const soldier = getSoldier(id);
  if (!soldier || soldier.dead) return;
  await updateSoldier(id, { dead: true });
  const actor = game.actors.get(soldier.actorId);
  if (actor) {
    try {
      await actor.toggleStatusEffect(CONFIG.specialStatusEffects.DEFEATED ?? "dead", { active: true, overlay: true });
    } catch (err) { console.warn(`${MODULE_ID} | Could not mark token as dead`, err); }
  }
  if (announce) {
    ChatMessage.implementation.create({
      speaker: { alias: "Crew Roster" },
      content: `<p><i class="fa-solid fa-skull"></i> <strong>${escapeHTML(displayName(soldier))}</strong> has fallen.</p>`
    });
  }
}

async function reviveSoldier(id) {
  const soldier = getSoldier(id);
  if (!soldier) return;
  await updateSoldier(id, { dead: false });
  const actor = game.actors.get(soldier.actorId);
  if (actor) {
    try {
      await actor.toggleStatusEffect(CONFIG.specialStatusEffects.DEFEATED ?? "dead", { active: false });
    } catch (err) { console.warn(`${MODULE_ID} | Could not clear dead status`, err); }
  }
}

/* -------------------------------------------- */
/*  Tokens                                      */
/* -------------------------------------------- */

function preferredActorType() {
  const types = game.documentTypes.Actor.filter(t => t !== CONST.BASE_DOCUMENT_TYPE);
  return ["npc", "character"].find(t => types.includes(t)) ?? types[0] ?? CONST.BASE_DOCUMENT_TYPE;
}

async function getCrewFolder() {
  const existing = game.folders.find(f => f.type === "Actor" && f.getFlag(MODULE_ID, "crew"));
  if (existing) return existing;
  return Folder.implementation.create({ name: "Crew", type: "Actor", flags: { [MODULE_ID]: { crew: true } } });
}

/** Each soldier gets one linked actor, created the first time they are placed on a map. */
async function ensureActor(soldier) {
  const name = displayName(soldier);
  const img = soldier.img || FALLBACK_IMG;
  const tint = soldier.img ? "#ffffff" : soldierColor(soldier);
  const ALWAYS = CONST.TOKEN_DISPLAY_MODES.ALWAYS;

  let actor = game.actors.get(soldier.actorId);
  if (actor) {
    await actor.update({
      name, img,
      "prototypeToken.name": name,
      "prototypeToken.texture.src": img,
      "prototypeToken.texture.tint": tint
    });
    return actor;
  }

  const folder = await getCrewFolder();
  actor = await Actor.implementation.create({
    name, img,
    type: preferredActorType(),
    folder: folder?.id,
    prototypeToken: { name, actorLink: true, displayName: ALWAYS, texture: { src: img, tint } },
    flags: { [MODULE_ID]: { soldierId: soldier.id } }
  });
  await updateSoldier(soldier.id, { actorId: actor.id });
  return actor;
}

async function placeSoldierToken(soldierId, x, y) {
  if (!requireGM()) return;
  if (!canvas.scene) return;
  const soldier = getSoldier(soldierId);
  if (!soldier) return;

  const actor = await ensureActor(soldier);
  const tokenDoc = await actor.getTokenDocument({
    name: displayName(soldier),
    actorLink: true,
    displayName: CONST.TOKEN_DISPLAY_MODES.ALWAYS,
    texture: {
      src: soldier.img || FALLBACK_IMG,
      tint: soldier.img ? "#ffffff" : soldierColor(soldier)
    }
  });
  const data = tokenDoc.toObject();

  // Centre the token on the drop point, then snap to the grid.
  const size = canvas.grid.size;
  const topLeft = { x: x - ((data.width ?? 1) * size) / 2, y: y - ((data.height ?? 1) * size) / 2 };
  const snapped = canvas.grid.getSnappedPoint(topLeft, { mode: CONST.GRID_SNAPPING_MODES.TOP_LEFT_VERTEX });
  data.x = snapped.x;
  data.y = snapped.y;

  await canvas.scene.createEmbeddedDocuments("Token", [data]);
}

/* -------------------------------------------- */
/*  Roster window                               */
/* -------------------------------------------- */

class CrewRosterApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "crew-roster-app",
    classes: ["crew-roster"],
    window: { title: "Crew Roster", icon: "fa-solid fa-people-group", resizable: true },
    position: { width: 820, height: 680 },
    actions: {
      addNameless: CrewRosterApp.#onAddNameless,
      addNamed: CrewRosterApp.#onAddNamed,
      toggleDead: CrewRosterApp.#onToggleDead,
      deleteSoldier: CrewRosterApp.#onDelete,
      pickImage: CrewRosterApp.#onPickImage,
      clearImage: CrewRosterApp.#onClearImage,
      toggleShowDead: CrewRosterApp.#onToggleShowDead,
      openWheel: () => CrewRoster.openWheel()
    }
  };

  static PARTS = {
    roster: { template: `modules/${MODULE_ID}/templates/roster.hbs`, scrollable: [".crew-list"] }
  };

  showDead = true;
  search = "";

  async _prepareContext(options) {
    const soldiers = getRoster().sort((a, b) => a.number - b.number);
    const pcs = Object.fromEntries(playerCharacters().map(a => [a.id, a.name]));
    const rows = soldiers
      .filter(s => this.showDead || !s.dead)
      .map(s => {
        const assignedName = game.actors.get(s.assignedTo)?.name ?? "";
        const name = displayName(s);
        return {
          ...s,
          displayName: name,
          named: isNamed(s),
          img: s.img || FALLBACK_IMG,
          hasImg: !!s.img,
          color: soldierColor(s),
          assignedName,
          searchText: `${name} #${s.number} ${s.description ?? ""} ${assignedName}`.toLowerCase()
        };
      });
    const dead = soldiers.filter(s => s.dead).length;
    return {
      isGM: game.user.isGM,
      rows, pcs,
      alive: soldiers.length - dead,
      dead,
      named: soldiers.filter(s => isNamed(s) && !s.dead).length,
      showDead: this.showDead,
      search: this.search
    };
  }

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.element.addEventListener("change", this.#onFieldChange.bind(this));
    this.element.addEventListener("dragstart", this.#onDragStart.bind(this));
    this.element.addEventListener("input", event => {
      if (!event.target.matches("input[name=search]")) return;
      this.search = event.target.value;
      this.#applySearch();
    });
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    this.#applySearch();
  }

  #applySearch() {
    const term = this.search.trim().toLowerCase();
    for (const row of this.element.querySelectorAll(".crew-row")) {
      row.hidden = !!term && !row.dataset.search.includes(term);
    }
  }

  async #onFieldChange(event) {
    const field = event.target.dataset.field;
    const id = event.target.closest("[data-soldier-id]")?.dataset.soldierId;
    if (!field || !id || !requireGM()) return;
    let value = event.target.value;
    if (field === "assignedTo") value = value || null;
    if (field === "name") value = value.trim();
    await updateSoldier(id, { [field]: value });
  }

  #onDragStart(event) {
    const el = event.target.closest?.("[data-drag-soldier]");
    if (!el) return;
    event.dataTransfer.setData("text/plain", JSON.stringify({ type: DRAG_TYPE, soldierId: el.dataset.dragSoldier }));
  }

  static #soldierId(target) {
    return target.closest("[data-soldier-id]")?.dataset.soldierId;
  }

  static async #onAddNameless(event, target) {
    if (!requireGM()) return;
    const input = this.element.querySelector("input[name=addCount]");
    const count = Math.clamp(Number(input?.value) || 0, 1, 500);
    await addSoldiers(Array.from({ length: count }, () => ({})));
  }

  static async #onAddNamed(event, target) {
    if (!requireGM()) return;
    const name = await DialogV2.prompt({
      window: { title: "Add named soldier" },
      content: `<div class="form-group"><label>Name</label><input type="text" name="name" autofocus></div>`,
      ok: { label: "Add", callback: (ev, button) => button.form.elements.name.value.trim() },
      rejectClose: false
    });
    if (name) await addSoldiers([{ name }]);
  }

  static async #onToggleDead(event, target) {
    if (!requireGM()) return;
    const id = CrewRosterApp.#soldierId(target);
    const soldier = getSoldier(id);
    if (!soldier) return;
    if (soldier.dead) await reviveSoldier(id);
    else await killSoldier(id);
  }

  static async #onDelete(event, target) {
    if (!requireGM()) return;
    const id = CrewRosterApp.#soldierId(target);
    const soldier = getSoldier(id);
    if (!soldier) return;
    const ok = await DialogV2.confirm({
      window: { title: "Remove soldier" },
      content: `<p>Remove <strong>${escapeHTML(displayName(soldier))}</strong> from the roster entirely? (To mark them dead, use the skull instead.)</p>`,
      rejectClose: false
    });
    if (!ok) return;
    await saveRoster(getRoster().filter(s => s.id !== id));
  }

  static async #onPickImage(event, target) {
    if (!game.user.isGM) return;
    const id = CrewRosterApp.#soldierId(target);
    const soldier = getSoldier(id);
    if (!soldier) return;
    const FilePicker = foundry.applications.apps.FilePicker.implementation;
    const picker = new FilePicker({
      type: "image",
      current: soldier.img || "",
      callback: path => updateSoldier(id, { img: path })
    });
    picker.render(true);
  }

  static async #onClearImage(event, target) {
    if (!requireGM()) return;
    await updateSoldier(CrewRosterApp.#soldierId(target), { img: "" });
  }

  static #onToggleShowDead(event, target) {
    this.showDead = target.checked;
    this.render();
  }
}

/* -------------------------------------------- */
/*  Wheel of fortune                            */
/* -------------------------------------------- */

const SPIN_MS = 5000;

class CrewWheelApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "crew-roster-wheel",
    classes: ["crew-roster", "crew-wheel"],
    window: { title: "Wheel of Fortune", icon: "fa-solid fa-dharmachakra" },
    position: { width: 460, height: "auto" },
    actions: {
      spin: CrewWheelApp.#onSpin,
      kill: CrewWheelApp.#onKill,
      spare: CrewWheelApp.#onSpare
    }
  };

  static PARTS = {
    wheel: { template: `modules/${MODULE_ID}/templates/wheel.hbs` }
  };

  includeNamed = true;
  rotation = 0;
  spinning = false;
  resultId = null;
  wheelPool = [];

  currentPool() {
    return getRoster()
      .filter(s => !s.dead && (this.includeNamed || !isNamed(s)))
      .sort((a, b) => a.number - b.number);
  }

  async _prepareContext(options) {
    if (!this.spinning) this.wheelPool = this.currentPool();
    let result = null;
    const s = this.resultId ? getSoldier(this.resultId) : null;
    if (s) {
      result = {
        id: s.id,
        displayName: displayName(s),
        img: s.img || FALLBACK_IMG,
        hasImg: !!s.img,
        color: soldierColor(s),
        description: s.description,
        assignedName: game.actors.get(s.assignedTo)?.name ?? "",
        dead: s.dead
      };
    }
    return {
      isGM: game.user.isGM,
      count: this.wheelPool.length,
      includeNamed: this.includeNamed,
      spinning: this.spinning,
      result
    };
  }

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.element.addEventListener("change", event => {
      if (event.target.name !== "includeNamed") return;
      this.includeNamed = event.target.checked;
      this.resultId = null;
      this.render();
    });
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    const wheel = this.element.querySelector("canvas.crew-wheel-canvas");
    if (!wheel) return;
    this.#draw(wheel);
    wheel.style.transition = "none";
    wheel.style.transform = `rotate(${this.rotation}deg)`;
  }

  #draw(el) {
    const ctx = el.getContext("2d");
    const pool = this.wheelPool;
    const n = pool.length;
    const c = el.width / 2;
    const r = c - 4;
    ctx.clearRect(0, 0, el.width, el.height);

    if (!n) {
      ctx.fillStyle = "#555";
      ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#eee"; ctx.font = "bold 20px sans-serif"; ctx.textAlign = "center";
      ctx.fillText("No soldiers left", c, c + 7);
      return;
    }

    const slice = (Math.PI * 2) / n;
    const fontSize = Math.clamp(r * 0.72 * slice * 0.85, 7, 16);
    for (let i = 0; i < n; i++) {
      const start = -Math.PI / 2 + i * slice;
      ctx.beginPath();
      ctx.moveTo(c, c);
      ctx.arc(c, c, r, start, start + slice);
      ctx.closePath();
      ctx.fillStyle = PALETTE[i % PALETTE.length];
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.45)";
      ctx.lineWidth = n > 60 ? 0.5 : 1;
      ctx.stroke();

      const s = pool[i];
      let label = isNamed(s) ? s.name.trim() : `#${s.number}`;
      if (label.length > 14) label = `${label.slice(0, 13)}…`;
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate(start + slice / 2);
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#111";
      ctx.font = `${isNamed(s) ? "bold " : ""}${fontSize}px sans-serif`;
      ctx.fillText(label, r - 8, 0);
      ctx.restore();
    }

    ctx.beginPath();
    ctx.arc(c, c, 18, 0, Math.PI * 2);
    ctx.fillStyle = "#222";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ddd";
    ctx.stroke();
  }

  static async #onSpin(event, target) {
    if (!requireGM() || this.spinning) return;
    this.resultId = null;
    this.wheelPool = this.currentPool();
    const pool = this.wheelPool;
    if (!pool.length) return ui.notifications.warn("There is nobody left to pick.");

    const idx = Math.floor(Math.random() * pool.length);
    const sliceDeg = 360 / pool.length;
    const jitter = (Math.random() - 0.5) * sliceDeg * 0.7;
    // Slice i is centred at (i + 0.5) * sliceDeg clockwise from the top; rotate it back under the pointer.
    const landing = (((360 - (idx + 0.5) * sliceDeg + jitter) % 360) + 360) % 360;
    const base = this.rotation - (this.rotation % 360);
    const finalRotation = base + 360 * 6 + landing;

    this.spinning = true;
    await this.render();
    const wheel = this.element.querySelector("canvas.crew-wheel-canvas");
    // Force layout so the transition starts from the current angle.
    void wheel.offsetWidth;
    wheel.style.transition = `transform ${SPIN_MS}ms cubic-bezier(0.12, 0.8, 0.2, 1)`;
    wheel.style.transform = `rotate(${finalRotation}deg)`;
    this.rotation = finalRotation;

    await new Promise(resolve => setTimeout(resolve, SPIN_MS + 150));
    this.spinning = false;
    this.resultId = pool[idx].id;
    this.render();
  }

  static async #onKill(event, target) {
    if (!requireGM() || !this.resultId) return;
    await killSoldier(this.resultId);
  }

  static #onSpare(event, target) {
    this.resultId = null;
    this.render();
  }
}

/* -------------------------------------------- */
/*  Public API & hooks                          */
/* -------------------------------------------- */

const CrewRoster = {
  rosterApp: null,
  wheelApp: null,
  open() {
    this.rosterApp ??= new CrewRosterApp();
    return this.rosterApp.render({ force: true });
  },
  openWheel() {
    this.wheelApp ??= new CrewWheelApp();
    return this.wheelApp.render({ force: true });
  },
  refresh() {
    if (this.rosterApp?.rendered) this.rosterApp.render();
    if (this.wheelApp?.rendered && !this.wheelApp.spinning) this.wheelApp.render();
  },
  getRoster, addSoldiers, killSoldier, reviveSoldier, placeSoldierToken
};

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "roster", {
    scope: "world",
    config: false,
    type: Object,
    default: { soldiers: [] },
    onChange: () => CrewRoster.refresh()
  });
  game.modules.get(MODULE_ID).api = CrewRoster;
});

// A button in the Token controls (left toolbar).
Hooks.on("getSceneControlButtons", controls => {
  const tokens = controls.tokens;
  if (!tokens?.tools) return;
  tokens.tools.crewRoster = {
    name: "crewRoster",
    title: "Crew Roster",
    icon: "fa-solid fa-people-group",
    order: Object.keys(tokens.tools).length,
    button: true,
    visible: true,
    onChange: () => CrewRoster.open()
  };
});

// A button at the top of the Actors sidebar.
Hooks.on("renderActorDirectory", (app, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0];
  const actions = root?.querySelector(".header-actions");
  if (!actions || actions.querySelector(".crew-roster-open")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "crew-roster-open";
  button.innerHTML = `<i class="fa-solid fa-people-group"></i> Crew Roster`;
  button.addEventListener("click", () => CrewRoster.open());
  actions.append(button);
});

// Dropping a soldier from the roster onto the map.
Hooks.on("dropCanvasData", (canvasRef, data) => {
  if (data?.type !== DRAG_TYPE) return;
  placeSoldierToken(data.soldierId, data.x, data.y);
  return false;
});
