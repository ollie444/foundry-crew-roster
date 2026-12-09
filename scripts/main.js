/**
 * Crew Roster — track the soldiers travelling with the party.
 * Foundry VTT v13+ (ApplicationV2).
 */

const MODULE_ID = "crew-roster";
const SOCKET = `module.${MODULE_ID}`;
const FALLBACK_IMG = `modules/${MODULE_ID}/assets/soldier.svg`;
const DRAG_TYPE = "CrewSoldier";
const MAX_WOUNDS = 2;
const SUCCESS_TARGET = 10;
const ACTION_DAMAGE = 10;
const BLOODIED = "bloodied";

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

function normalize(s) {
  return { description: "", assignedTo: null, img: "", dead: false, actorId: null, wounds: 0, xp: 0, ...s };
}

function getRoster() {
  const data = game.settings.get(MODULE_ID, "roster");
  return foundry.utils.deepClone(data?.soldiers ?? []).map(normalize);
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

const isNamed = s => !!s.name?.trim();
const displayName = s => (isNamed(s) ? s.name.trim() : `Soldier #${s.number}`);
const soldierColor = s => PALETTE[(Math.max(1, s.number) - 1) % PALETTE.length];

function escapeHTML(str) {
  return String(str ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
}

/** Actors that belong to players (the PCs soldiers can be assigned to). */
function playerCharacters() {
  return game.actors
    .filter(a => (a.hasPlayerOwner || a.type === "character") && !a.getFlag(MODULE_ID, "soldierId"))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A soldier is active while a token of theirs is on the scene being viewed. */
function isActive(s, scene = canvas?.scene) {
  return !!(s.actorId && scene?.tokens.some(t => t.actorId === s.actorId));
}

function canControl(soldier, user = game.user) {
  if (!soldier) return false;
  if (user.isGM) return true;
  return !!game.actors.get(soldier.assignedTo)?.testUserPermission(user, "OWNER");
}

/** Active, living soldiers assigned to a PC: the pool for "Take a hit". */
function hitPool(actorId, scene = canvas?.scene) {
  return getRoster()
    .filter(s => s.assignedTo === actorId && !s.dead && isActive(s, scene))
    .sort((a, b) => a.number - b.number);
}

function woundPips(s) {
  return Array.from({ length: MAX_WOUNDS }, (_, i) => ({ n: i + 1, filled: s.wounds > i }));
}

/** Template-ready view of a soldier. */
function soldierView(s) {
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
    active: isActive(s),
    bloodied: !s.dead && s.wounds > 0,
    pips: woundPips(s),
    canControl: canControl(s),
    searchText: `${name} #${s.number} ${s.description ?? ""} ${assignedName}`.toLowerCase()
  };
}

function postChat(content, options = {}) {
  return ChatMessage.implementation.create({ speaker: { alias: "Crew Roster" }, content, ...options });
}

/* -------------------------------------------- */
/*  Mutations (run by a GM)                     */
/* -------------------------------------------- */

async function addSoldiers(entries) {
  const soldiers = getRoster();
  let next = soldiers.reduce((max, s) => Math.max(max, s.number ?? 0), 0) + 1;
  for (const entry of entries) {
    soldiers.push(normalize({ id: foundry.utils.randomID(), number: next++, name: entry.name ?? "" }));
  }
  await saveRoster(soldiers);
}

async function setStatus(actor, statusId, active, overlay = false) {
  if (!actor || !statusId) return;
  if (actor.statuses?.has(statusId) === active) return;
  try {
    await actor.toggleStatusEffect(statusId, { active, overlay });
  } catch (err) {
    console.warn(`${MODULE_ID} | Could not set status ${statusId}`, err);
  }
}

/** Mirror wounds and death onto the soldier's linked actor (and so their tokens). */
async function syncStatus(id) {
  const s = getSoldier(id);
  const actor = game.actors.get(s?.actorId);
  if (!actor) return;
  await setStatus(actor, CONFIG.specialStatusEffects.DEFEATED ?? "dead", s.dead, true);
  await setStatus(actor, BLOODIED, !s.dead && s.wounds > 0);
}

async function killSoldier(id, { announce = true } = {}) {
  const s = getSoldier(id);
  if (!s || s.dead) return;
  await updateSoldier(id, { dead: true });
  await syncStatus(id);
  if (announce) {
    await postChat(`<p><i class="fa-solid fa-skull"></i> <strong>${escapeHTML(displayName(s))}</strong> has fallen.</p>`);
  }
}

async function reviveSoldier(id) {
  await updateSoldier(id, { dead: false, wounds: 0 });
  await syncStatus(id);
}

/** Set wounds; reaching MAX_WOUNDS kills the soldier. */
async function applyWounds(id, wounds) {
  const s = getSoldier(id);
  if (!s || s.dead) return;
  wounds = Math.clamp(wounds, 0, MAX_WOUNDS);
  await updateSoldier(id, { wounds });
  if (wounds >= MAX_WOUNDS) await killSoldier(id);
  else await syncStatus(id);
}

function ownershipFor(s) {
  const { NONE, OWNER } = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const ownership = { default: NONE };
  const pc = game.actors.get(s.assignedTo);
  if (pc) {
    for (const user of game.users) {
      if (!user.isGM && pc.testUserPermission(user, "OWNER")) ownership[user.id] = OWNER;
    }
  }
  return ownership;
}

/** Players who own the PC also own that PC's soldiers, so they can move their tokens. */
async function syncOwnership(id) {
  const s = getSoldier(id);
  const actor = game.actors.get(s?.actorId);
  if (actor) await actor.update({ ownership: ownershipFor(s) }, { diff: false, recursive: false });
}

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

  let actor = game.actors.get(soldier.actorId);
  if (actor) {
    await actor.update({
      name, img,
      "prototypeToken.name": name,
      "prototypeToken.texture.src": img,
      "prototypeToken.texture.tint": tint
    });
    await syncOwnership(soldier.id);
    return actor;
  }

  const folder = await getCrewFolder();
  actor = await Actor.implementation.create({
    name, img,
    type: preferredActorType(),
    folder: folder?.id,
    ownership: ownershipFor(soldier),
    prototypeToken: {
      name, actorLink: true,
      displayName: CONST.TOKEN_DISPLAY_MODES.ALWAYS,
      texture: { src: img, tint }
    },
    flags: { [MODULE_ID]: { soldierId: soldier.id } }
  });
  await updateSoldier(soldier.id, { actorId: actor.id });
  await syncStatus(soldier.id);
  return actor;
}

async function placeSoldierToken(id, sceneId, x, y) {
  const scene = game.scenes.get(sceneId);
  const soldier = getSoldier(id);
  if (!scene || !soldier) return;

  const actor = await ensureActor(soldier);
  const tokenDoc = await actor.getTokenDocument({
    name: displayName(soldier),
    actorLink: true,
    displayName: CONST.TOKEN_DISPLAY_MODES.ALWAYS,
    texture: {
      src: soldier.img || FALLBACK_IMG,
      tint: soldier.img ? "#ffffff" : soldierColor(soldier)
    }
  }, { parent: scene });
  const data = tokenDoc.toObject();

  // Centre the token on the drop point, then snap to the grid.
  const size = scene.grid.size;
  const topLeft = { x: x - ((data.width ?? 1) * size) / 2, y: y - ((data.height ?? 1) * size) / 2 };
  const snapped = scene.grid.getSnappedPoint(topLeft, { mode: CONST.GRID_SNAPPING_MODES.TOP_LEFT_VERTEX });
  data.x = snapped.x;
  data.y = snapped.y;

  await scene.createEmbeddedDocuments("Token", [data]);
}

/* -------------------------------------------- */
/*  Requests: players ask the GM to act         */
/* -------------------------------------------- */

const HANDLERS = {
  async setWounds({ id, wounds }) {
    await applyWounds(id, wounds);
  },

  async addWounds({ id, amount = 1, reason }) {
    const s = getSoldier(id);
    if (!s || s.dead) return;
    const wounds = Math.min(s.wounds + amount, MAX_WOUNDS);
    const name = `<strong>${escapeHTML(displayName(s))}</strong>`;
    const tally = `(${wounds}/${MAX_WOUNDS} wounds)`;
    const pc = escapeHTML(game.actors.get(s.assignedTo)?.name ?? "their commander");
    if (reason === "hit") {
      await postChat(`<p><i class="fa-solid fa-burst"></i> ${name} takes a hit! ${tally}</p>`);
    } else if (reason === "protect") {
      const effect = amount >= 2 ? "The damage is negated." : "The damage is halved.";
      await postChat(`<p><i class="fa-solid fa-shield-halved"></i> ${name} takes the hit for ${pc}. ${effect} ${tally}</p>`);
    }
    await applyWounds(id, s.wounds + amount);
  },

  async actionResult({ id, success }) {
    const s = getSoldier(id);
    if (!s || s.dead) return;
    if (success) await updateSoldier(id, { xp: s.xp + 1 });
    else await applyWounds(id, s.wounds + 1);
  },

  async kill({ id }) {
    await killSoldier(id);
  },

  async revive({ id }) {
    await reviveSoldier(id);
  },

  async adjustXp({ id, delta }) {
    const s = getSoldier(id);
    if (s) await updateSoldier(id, { xp: Math.max(0, s.xp + Number(delta || 0)) });
  },

  async place({ id, sceneId, x, y }) {
    await placeSoldierToken(id, sceneId, x, y);
  }
};

const GM_ONLY = new Set(["revive"]);

// The GM applies requests one at a time so concurrent changes don't overwrite each other.
let queue = Promise.resolve();
function runAsGM(action, data, user) {
  const task = queue.then(async () => {
    const handler = HANDLERS[action];
    if (!handler) return;
    const soldier = getSoldier(data?.id);
    if (!user.isGM && (GM_ONLY.has(action) || !canControl(soldier, user))) {
      console.warn(`${MODULE_ID} | ${user.name} may not ${action} this soldier.`);
      return;
    }
    await handler(data, user);
  });
  queue = task.catch(err => console.error(`${MODULE_ID} | ${action} failed`, err));
  return queue;
}

async function request(action, data) {
  if (game.user.isGM) return runAsGM(action, data, game.user);
  if (!game.users.activeGM) {
    ui.notifications.warn("A GM needs to be connected to update the crew.");
    return;
  }
  game.socket.emit(SOCKET, { action, data, userId: game.user.id });
}

/* -------------------------------------------- */
/*  Player-facing actions                       */
/* -------------------------------------------- */

async function actionRoll(id) {
  const s = getSoldier(id);
  if (!s || s.dead || !canControl(s)) return;
  const name = escapeHTML(displayName(s));
  const roll = await new Roll("1d20").evaluate();
  const success = roll.total >= SUCCESS_TARGET;
  const target = game.user.targets.first()?.name;
  const against = target ? ` against <strong>${escapeHTML(target)}</strong>` : "";
  const outcome = success
    ? `<div class="crew-chat-success">Success! ${ACTION_DAMAGE} damage to an adjacent target. +1 XP</div>`
    : `<div class="crew-chat-fail">Failure. ${name} takes a wound.</div>`;
  const actor = game.actors.get(s.actorId);
  await roll.toMessage({
    speaker: actor ? ChatMessage.getSpeaker({ actor }) : { alias: displayName(s) },
    flavor: `<strong>${name}</strong>: action roll${against}${outcome}`
  });
  await request("actionResult", { id, success });
}

async function setWoundsFromPip(id, n) {
  const s = getSoldier(id);
  if (!s || s.dead || !canControl(s)) return;
  const wounds = s.wounds >= n ? n - 1 : n;
  if (wounds >= MAX_WOUNDS) {
    const ok = await DialogV2.confirm({
      window: { title: "Fatal wound" },
      content: `<p>That is wound ${MAX_WOUNDS}: <strong>${escapeHTML(displayName(s))}</strong> will die.</p>`,
      rejectClose: false
    });
    if (!ok) return;
  }
  await request("setWounds", { id, wounds });
}

async function confirmKill(id) {
  const s = getSoldier(id);
  if (!s || s.dead || !canControl(s)) return;
  const ok = await DialogV2.confirm({
    window: { title: "Mark as dead" },
    content: `<p>Mark <strong>${escapeHTML(displayName(s))}</strong> as dead?</p>`,
    rejectClose: false
  });
  if (ok) await request("kill", { id });
}

async function protectDialog(id) {
  const s = getSoldier(id);
  if (!s || s.dead || !canControl(s)) return;
  const name = escapeHTML(displayName(s));
  const pc = escapeHTML(game.actors.get(s.assignedTo)?.name ?? "their commander");
  const fatal = n => (s.wounds + n >= MAX_WOUNDS ? " (they die)" : "");
  const choice = await DialogV2.wait({
    window: { title: "Take the hit" },
    content: `<p>${pc} is taking damage. How many wounds does <strong>${name}</strong> take for them?</p>`,
    buttons: [
      { action: "1", label: `1 wound: halve the damage${fatal(1)}`, icon: "fa-solid fa-shield-halved" },
      { action: "2", label: `2 wounds: negate it${fatal(2)}`, icon: "fa-solid fa-shield" },
      { action: "cancel", label: "Cancel", default: true }
    ],
    rejectClose: false
  });
  const amount = Number(choice);
  if (amount > 0) await request("addWounds", { id, amount, reason: "protect" });
}

async function takeAHit(actorId) {
  const pc = game.actors.get(actorId);
  if (!pc) return;
  if (!game.user.isGM && !pc.isOwner) return;
  if (!hitPool(actorId).length) {
    ui.notifications.warn(`${pc.name} has no active soldiers on this scene.`);
    return;
  }
  const wheel = CrewRoster.getWheel({ mode: "hit", actorId });
  await wheel.render({ force: true });
  wheel.spin();
}

const soldierIdOf = target => target.closest("[data-soldier-id]")?.dataset.soldierId;

/** Row actions shared by the roster and the My Crew panel. */
const SOLDIER_ACTIONS = {
  setWounds: (event, target) => setWoundsFromPip(soldierIdOf(target), Number(target.dataset.value)),
  actionRoll: (event, target) => actionRoll(soldierIdOf(target)),
  protect: (event, target) => protectDialog(soldierIdOf(target)),
  markDead: (event, target) => confirmKill(soldierIdOf(target)),
  revive: (event, target) => request("revive", { id: soldierIdOf(target) }),
  xpUp: (event, target) => request("adjustXp", { id: soldierIdOf(target), delta: 1 }),
  xpDown: (event, target) => request("adjustXp", { id: soldierIdOf(target), delta: -1 }),
  takeHit: (event, target) => takeAHit(target.closest("[data-actor-id]")?.dataset.actorId),
  openGuide: () => CrewRoster.openGuide(),
  openRoster: () => CrewRoster.open(),
  openMyCrew: () => CrewRoster.openMyCrew(),
  openWheel: () => CrewRoster.getWheel({ mode: "fate" }).render({ force: true })
};

function requireGM() {
  if (game.user.isGM) return true;
  ui.notifications.warn("Only the GM can change the crew roster.");
  return false;
}

/* -------------------------------------------- */
/*  Roster window (everyone; GM edits)          */
/* -------------------------------------------- */

class CrewRosterApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "crew-roster-app",
    classes: ["crew-roster"],
    window: { title: "Crew Roster", icon: "fa-solid fa-people-group", resizable: true },
    position: { width: 1020, height: 700 },
    actions: {
      ...SOLDIER_ACTIONS,
      addNameless: CrewRosterApp.#onAddNameless,
      addNamed: CrewRosterApp.#onAddNamed,
      toggleDead: CrewRosterApp.#onToggleDead,
      deleteSoldier: CrewRosterApp.#onDelete,
      pickImage: CrewRosterApp.#onPickImage,
      clearImage: CrewRosterApp.#onClearImage,
      toggleShowDead: CrewRosterApp.#onToggleShowDead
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
    const rows = soldiers.filter(s => this.showDead || !s.dead).map(soldierView);
    const dead = soldiers.filter(s => s.dead).length;
    return {
      isGM: game.user.isGM,
      rows, pcs,
      alive: soldiers.length - dead,
      dead,
      active: soldiers.filter(s => !s.dead && isActive(s)).length,
      named: soldiers.filter(s => isNamed(s) && !s.dead).length,
      showDead: this.showDead,
      search: this.search
    };
  }

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.element.addEventListener("change", this.#onFieldChange.bind(this));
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
    if (field === "xp") value = Math.max(0, parseInt(value) || 0);
    await updateSoldier(id, { [field]: value });
    if (field === "assignedTo") await syncOwnership(id);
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
    const id = soldierIdOf(target);
    const s = getSoldier(id);
    if (!s) return;
    await request(s.dead ? "revive" : "kill", { id });
  }

  static async #onDelete(event, target) {
    if (!requireGM()) return;
    const id = soldierIdOf(target);
    const s = getSoldier(id);
    if (!s) return;
    const ok = await DialogV2.confirm({
      window: { title: "Remove soldier" },
      content: `<p>Remove <strong>${escapeHTML(displayName(s))}</strong> from the roster entirely? (To mark them dead, use the skull instead.)</p>`,
      rejectClose: false
    });
    if (ok) await saveRoster(getRoster().filter(x => x.id !== id));
  }

  static async #onPickImage(event, target) {
    if (!game.user.isGM) return;
    const id = soldierIdOf(target);
    const s = getSoldier(id);
    if (!s) return;
    const FilePicker = foundry.applications.apps.FilePicker.implementation;
    new FilePicker({ type: "image", current: s.img || "", callback: path => updateSoldier(id, { img: path }) }).render(true);
  }

  static async #onClearImage(event, target) {
    if (!requireGM()) return;
    await updateSoldier(soldierIdOf(target), { img: "" });
  }

  static #onToggleShowDead(event, target) {
    this.showDead = target.checked;
    this.render();
  }
}

/* -------------------------------------------- */
/*  My Crew panel (players see their own)       */
/* -------------------------------------------- */

class MyCrewApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "crew-roster-mine",
    classes: ["crew-roster", "crew-mine"],
    window: { title: "My Crew", icon: "fa-solid fa-user-shield", resizable: true },
    position: { width: 640, height: 600 },
    actions: { ...SOLDIER_ACTIONS }
  };

  static PARTS = {
    mine: { template: `modules/${MODULE_ID}/templates/my-crew.hbs`, scrollable: [".crew-groups"] }
  };

  get title() {
    return game.user.isGM ? "Crew by Character" : "My Crew";
  }

  async _prepareContext(options) {
    const soldiers = getRoster();
    const groups = playerCharacters()
      .filter(pc => (game.user.isGM ? soldiers.some(s => s.assignedTo === pc.id) : pc.isOwner))
      .map(pc => {
        const mine = soldiers
          .filter(s => s.assignedTo === pc.id)
          .sort((a, b) => (a.dead - b.dead) || (a.number - b.number))
          .map(soldierView);
        const alive = mine.filter(s => !s.dead);
        return {
          actorId: pc.id,
          name: pc.name,
          img: pc.img,
          soldiers: mine,
          alive: alive.length,
          active: alive.filter(s => s.active).length
        };
      });
    return { isGM: game.user.isGM, groups, sceneName: canvas?.scene?.name ?? "no scene" };
  }
}

/* -------------------------------------------- */
/*  Wheel of fortune                            */
/* -------------------------------------------- */

const SPIN_MS = 5000;

class CrewWheelApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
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

  constructor(options = {}) {
    super(options);
    /** "fate": GM picks anyone and may kill them. "hit": one PC's active soldiers, the pick takes a wound. */
    this.mode = options.mode ?? "fate";
    this.actorId = options.actorId ?? null;
  }

  includeNamed = true;
  rotation = 0;
  spinning = false;
  resultId = null;
  wheelPool = [];

  get title() {
    if (this.mode !== "hit") return "Wheel of Fortune";
    return `Take a hit: ${game.actors.get(this.actorId)?.name ?? "?"}`;
  }

  currentPool() {
    if (this.mode === "hit") return hitPool(this.actorId);
    return getRoster()
      .filter(s => !s.dead && (this.includeNamed || !isNamed(s)))
      .sort((a, b) => a.number - b.number);
  }

  canSpin() {
    if (this.mode === "hit") return game.user.isGM || !!game.actors.get(this.actorId)?.isOwner;
    return game.user.isGM;
  }

  async _prepareContext(options) {
    if (!this.spinning) this.wheelPool = this.currentPool();
    const s = this.resultId ? getSoldier(this.resultId) : null;
    return {
      fate: this.mode === "fate",
      canSpin: this.canSpin(),
      count: this.wheelPool.length,
      includeNamed: this.includeNamed,
      spinning: this.spinning,
      result: s ? soldierView(s) : null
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
      ctx.fillText("No soldiers to pick", c, c + 7);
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

  async spin() {
    if (this.spinning || !this.canSpin()) return;
    this.resultId = null;
    this.wheelPool = this.currentPool();
    const pool = this.wheelPool;
    if (!pool.length) return ui.notifications.warn("There is nobody to pick.");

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
    void wheel.offsetWidth; // start the transition from the current angle
    wheel.style.transition = `transform ${SPIN_MS}ms cubic-bezier(0.12, 0.8, 0.2, 1)`;
    wheel.style.transform = `rotate(${finalRotation}deg)`;
    this.rotation = finalRotation;

    await new Promise(resolve => setTimeout(resolve, SPIN_MS + 150));
    this.spinning = false;
    this.resultId = pool[idx].id;
    await this.render();
    if (this.mode === "hit") await request("addWounds", { id: this.resultId, amount: 1, reason: "hit" });
  }

  static #onSpin() {
    return this.spin();
  }

  static async #onKill() {
    if (!requireGM() || !this.resultId) return;
    await request("kill", { id: this.resultId });
  }

  static #onSpare() {
    this.resultId = null;
    this.render();
  }
}

/* -------------------------------------------- */
/*  Rules guide                                 */
/* -------------------------------------------- */

class CrewGuideApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "crew-roster-guide",
    classes: ["crew-roster", "crew-guide"],
    window: { title: "Crew Rules", icon: "fa-solid fa-book-open", resizable: true },
    position: { width: 520, height: 640 }
  };

  static PARTS = {
    guide: { template: `modules/${MODULE_ID}/templates/guide.hbs`, scrollable: [""] }
  };

  async _prepareContext() {
    return { maxWounds: MAX_WOUNDS, target: SUCCESS_TARGET, damage: ACTION_DAMAGE };
  }
}

/* -------------------------------------------- */
/*  Public API & hooks                          */
/* -------------------------------------------- */

const CrewRoster = {
  rosterApp: null,
  myCrewApp: null,
  guideApp: null,
  wheels: new Map(),

  open() {
    this.rosterApp ??= new CrewRosterApp();
    return this.rosterApp.render({ force: true });
  },
  openMyCrew() {
    this.myCrewApp ??= new MyCrewApp();
    return this.myCrewApp.render({ force: true });
  },
  openGuide() {
    this.guideApp ??= new CrewGuideApp();
    return this.guideApp.render({ force: true });
  },
  getWheel({ mode = "fate", actorId = null } = {}) {
    const id = mode === "hit" ? `crew-roster-hit-${actorId}` : "crew-roster-wheel";
    if (!this.wheels.has(id)) this.wheels.set(id, new CrewWheelApp({ id, mode, actorId }));
    return this.wheels.get(id);
  },
  openWheel() {
    return this.getWheel({ mode: "fate" }).render({ force: true });
  },
  refresh() {
    for (const app of [this.rosterApp, this.myCrewApp]) if (app?.rendered) app.render();
    for (const wheel of this.wheels.values()) if (wheel.rendered && !wheel.spinning) wheel.render();
  },

  getRoster, addSoldiers, killSoldier, reviveSoldier, takeAHit, actionRoll, request
};

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "roster", {
    scope: "world",
    config: false,
    type: Object,
    default: { soldiers: [] },
    onChange: () => CrewRoster.refresh()
  });
  game.settings.register(MODULE_ID, "turnReminders", {
    name: "Take-a-hit reminders",
    hint: "From round 2 of combat, whisper a reminder with a Take a hit button when a character with active soldiers starts their turn.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });
  game.modules.get(MODULE_ID).api = CrewRoster;
});

Hooks.once("ready", () => {
  // Use the system's Bloodied status if it has one, otherwise add our own.
  if (!CONFIG.statusEffects.some(e => e.id === BLOODIED)) {
    CONFIG.statusEffects.push({ id: BLOODIED, name: "Bloodied", img: "icons/svg/blood.svg" });
  }

  game.socket.on(SOCKET, ({ action, data, userId } = {}) => {
    if (!game.users.activeGM?.isSelf) return;
    const user = game.users.get(userId);
    if (user) runAsGM(action, data, user);
  });

  // Portraits in any crew window can be dragged onto the map.
  document.addEventListener("dragstart", event => {
    const el = event.target.closest?.("[data-drag-soldier]");
    if (!el) return;
    event.dataTransfer.setData("text/plain", JSON.stringify({ type: DRAG_TYPE, soldierId: el.dataset.dragSoldier }));
  });
});

// Buttons in the Token controls (left toolbar).
Hooks.on("getSceneControlButtons", controls => {
  const tokens = controls.tokens;
  if (!tokens?.tools) return;
  const order = Object.keys(tokens.tools).length;
  tokens.tools.crewRoster = {
    name: "crewRoster", title: "Crew Roster", icon: "fa-solid fa-people-group",
    order, button: true, visible: true, onChange: () => CrewRoster.open()
  };
  tokens.tools.crewMine = {
    name: "crewMine", title: game.user.isGM ? "Crew by Character" : "My Crew", icon: "fa-solid fa-user-shield",
    order: order + 1, button: true, visible: true, onChange: () => CrewRoster.openMyCrew()
  };
});

// Buttons at the top of the Actors sidebar.
Hooks.on("renderActorDirectory", (app, html) => {
  const root = html instanceof HTMLElement ? html : html?.[0];
  const actions = root?.querySelector(".header-actions");
  if (!actions || actions.querySelector(".crew-roster-open")) return;
  const make = (label, icon, fn) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "crew-roster-open";
    button.innerHTML = `<i class="fa-solid ${icon}"></i> ${label}`;
    button.addEventListener("click", fn);
    return button;
  };
  actions.append(
    make("Crew Roster", "fa-people-group", () => CrewRoster.open()),
    make(game.user.isGM ? "Crew by Character" : "My Crew", "fa-user-shield", () => CrewRoster.openMyCrew())
  );
});

// Dropping a soldier onto the map (players may only place their own; the GM creates the token).
Hooks.on("dropCanvasData", (canvasRef, data) => {
  if (data?.type !== DRAG_TYPE) return;
  const soldier = getSoldier(data.soldierId);
  if (!canControl(soldier)) {
    ui.notifications.warn("You can only deploy soldiers assigned to your character.");
    return false;
  }
  request("place", { id: data.soldierId, sceneId: canvasRef.scene.id, x: data.x, y: data.y });
  return false;
});

// Active/inactive follows tokens on the viewed scene.
for (const hook of ["createToken", "deleteToken", "canvasReady"]) {
  Hooks.on(hook, () => CrewRoster.refresh());
}

// From round 2, remind a character's player to take a hit at the start of their turn.
Hooks.on("updateCombat", async (combat, changed) => {
  if (!game.users.activeGM?.isSelf || !game.settings.get(MODULE_ID, "turnReminders")) return;
  if (!("turn" in changed || "round" in changed) || combat.round < 2) return;
  const actor = combat.combatant?.actor;
  if (!actor) return;
  const pcId = actor.isToken ? actor.token?.actorId ?? actor.id : actor.id;
  const scene = combat.scene ?? canvas.scene;
  const pool = hitPool(pcId, scene);
  if (!pool.length) return;
  const owners = game.users.filter(u => u.isGM || actor.testUserPermission(u, "OWNER")).map(u => u.id);
  await postChat(
    `<p><i class="fa-solid fa-burst"></i> <strong>${escapeHTML(actor.name)}</strong>'s turn: take a hit for your crew (${pool.length} active).</p>
     <button type="button" data-crew-take-hit="${pcId}"><i class="fa-solid fa-dharmachakra"></i> Take a hit</button>`,
    { whisper: owners }
  );
});

Hooks.on("renderChatMessageHTML", (message, html) => {
  for (const button of html.querySelectorAll("[data-crew-take-hit]")) {
    button.addEventListener("click", event => {
      event.preventDefault();
      takeAHit(button.dataset.crewTakeHit);
    });
  }
});
