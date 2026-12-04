import { modules, formulas, glossary, mindmaps, episodes, tasks, placementQuestions, exams } from './content.js';
import { parseLocaleNumber, isAnswerCorrect, makeReviewDate, normalizeAttempt, readProgress, writeProgress } from './logic.js';

const STORAGE_KEY = 'vwl-trainer-state-v1';
const root = document.querySelector('#view-root');
const today = () => new Date().toISOString().slice(0, 10);
const moduleById = (id) => modules.find((item) => item.id === id) || modules[0];
const taskById = (id) => tasks.find((item) => item.id === id) || tasks[0];
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const safeText = (value, max = 5000) => typeof value === 'string' ? value.slice(0, max) : '';
const defaultState = () => ({
  view: 'start', moduleId: 'A', tier: 'exam', taskId: tasks[0].id, hintLevel: 0,
  attempts: {}, favorites: [], relevantModules: modules.filter((item) => !item.level).map((item) => item.id),
  settings: { theme: 'light', examDate: '', minutesPerDay: 30, planDays: 7 },
  placement: { done: false, answers: {} }, podcast: { id: episodes[0].id, chapter: 0, speed: 1, voice: '', completed: [] },
  exam: null, chart: { mode: 'demand', value: 5 }, mustKnow: {}, lastActive: today()
});

function readState() {
  try {
    const parsed = readProgress(localStorage, STORAGE_KEY);
    if (!parsed) return defaultState();
    const fresh = defaultState();
    if (!parsed || typeof parsed !== 'object') return fresh;
    return {
      ...fresh,
      ...parsed,
      settings: { ...fresh.settings, ...(parsed.settings || {}) },
      attempts: parsed.attempts && typeof parsed.attempts === 'object' ? parsed.attempts : {},
      favorites: Array.isArray(parsed.favorites) ? parsed.favorites.filter((id) => tasks.some((task) => task.id === id)) : [],
      relevantModules: Array.isArray(parsed.relevantModules) ? parsed.relevantModules.filter((id) => modules.some((item) => item.id === id)) : fresh.relevantModules,
      placement: { ...fresh.placement, ...(parsed.placement || {}) },
      podcast: { ...fresh.podcast, ...(parsed.podcast || {}) },
      chart: { ...fresh.chart, ...(parsed.chart || {}) }
    };
  } catch (error) {
    console.error('Der gespeicherte Lernstand konnte nicht gelesen werden.', error);
    return defaultState();
  }
}

let state = readState();
let episodeParagraph = 0;
let utteranceQueue = [];
let currentUtterance = null;
let speechActive = false;
let voices = [];
let toastTimer;
let reviewClock;

function saveState() {
  try {
    writeProgress(localStorage, STORAGE_KEY, state);
    updateDueBadge();
  } catch (error) {
    console.error('Der Lernstand konnte nicht gespeichert werden.', error);
    notify('Speichern nicht möglich. Prüfe bitte den freien Speicher deines Browsers.');
  }
}

function notify(message) {
  let toast = document.querySelector('.toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    document.body.append(toast);
  }
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3200);
}

function updateDueBadge() {
  const count = dueTasks().length;
  const badge = document.querySelector('#due-count');
  if (badge) badge.textContent = `${count} fällig`;
}

function dueTasks() {
  return tasks.filter((task) => state.attempts[task.id]?.due && state.attempts[task.id].due <= today());
}

function go(view, options = {}) {
  state.view = view;
  if (options.moduleId) state.moduleId = options.moduleId;
  if (options.taskId) state.taskId = options.taskId;
  if (options.tier) state.tier = options.tier;
  state.hintLevel = 0;
  stopSpeech();
  if (view !== 'practice') clearInterval(reviewClock);
  saveState();
  render();
  document.querySelector('#view-root').focus({ preventScroll: true });
  document.querySelector('#sidebar').classList.remove('open');
  document.querySelectorAll('.nav-link').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  document.querySelector('#breadcrumb').textContent = ({
    start: 'Start & Lernplan', learn: 'Verstehen', practice: 'Üben', maps: 'Mindmaps',
    podcasts: 'Podcasts', exam: 'Probeklassenarbeit', reference: 'Formeln & Glossar', progress: 'Mein Lernfortschritt'
  })[view] || 'VWL verstehen';
}

function render() {
  const renderers = { start: renderStart, learn: renderLearn, practice: renderPractice, maps: renderMaps, podcasts: renderPodcasts, exam: renderExam, reference: renderReference, progress: renderProgress };
  (renderers[state.view] || renderStart)();
  document.documentElement.dataset.theme = state.settings.theme === 'dark' ? 'dark' : 'light';
  document.querySelectorAll('.nav-link').forEach((button) => button.classList.toggle('active', button.dataset.view === state.view));
  document.querySelector('#breadcrumb').textContent = ({
    start: 'Start & Lernplan', learn: 'Verstehen', practice: 'Üben', maps: 'Mindmaps',
    podcasts: 'Podcasts', exam: 'Probeklassenarbeit', reference: 'Formeln & Glossar',
    progress: 'Mein Lernfortschritt', placement: 'Einstufungstest'
  })[state.view] || 'VWL verstehen';
  updateDueBadge();
}

function header(eyebrow, title, lead) {
  return `<div class="page-heading"><p class="eyebrow">${eyebrow}</p><h1>${title}</h1><p class="lede">${lead}</p></div>`;
}

function renderStart() {
  const planned = state.relevantModules.length || 1;
  const mastered = state.relevantModules.filter((id) => moduleMastery(id) >= 70).length;
  const progress = Math.round(mastered / planned * 100);
  const focusModules = modules.filter((item) => state.relevantModules.includes(item.id));
  const minutes = Number(state.settings.minutesPerDay) || 30;
  const dateRemaining = state.settings.examDate
    ? Math.max(1, Math.ceil((new Date(`${state.settings.examDate}T12:00:00`).getTime() - Date.now()) / 86400000))
    : null;
  const topicsPerDay = dateRemaining ? Math.ceil(focusModules.length / dateRemaining) : Math.min(3, focusModules.length);
  const dailyMinutes = minutes;
  const suggestion = dueTasks().length ? `${dueTasks().length} fällige Wiederholungen zuerst bearbeiten` : `Heute ${Math.min(3, focusModules.length)} prüfungsrelevante Themen verstehen und üben`;
  root.innerHTML = `${header('DEIN LERNRAUM', 'VWL verstehen – Schritt für Schritt sicherer werden', 'Verstehe die Zusammenhänge zuerst, übe dann in deinem Tempo und behalte im Blick, was du für deine Klassenarbeit noch wiederholen möchtest.')}
    <section class="hero" aria-label="Empfohlener nächster Schritt"><div class="hero-content">
      <p class="eyebrow">Dein nächster Schritt</p><h2>${suggestion}</h2>
      <p class="lede">Dein Lernplan passt sich an deine Prüfungsrelevanz und Wiederholungen an. Ohne Klassenarbeitsdatum funktioniert der freie Lernmodus genauso.</p>
      <div class="button-row"><button class="btn" data-action="practice-due">Fällige Aufgaben üben <span aria-hidden="true">→</span></button><button class="btn secondary" data-action="placement">Einstufungstest starten</button></div>
    </div></section>
    <div class="grid three" style="margin-top:15px">
      <div class="card"><div class="stat">${tasks.length}</div><div class="stat-label">Aufgaben im Trainer · 10 Themenmodule</div></div>
      <div class="card"><div class="stat">${Object.keys(state.attempts).length}</div><div class="stat-label">Aufgaben, die du schon bearbeitet hast</div></div>
      <div class="card"><div class="stat">${progress}%</div><div class="stat-label">deiner markierten Themen sicher wiederholt</div><div class="progress-track" style="margin-top:12px"><span style="width:${progress}%"></span></div></div>
    </div>
    <section class="section-head"><div><h2>Dein Lernplan</h2><p>${dailyMinutes} Minuten pro Tag · ungefähr ${topicsPerDay} Themen pro Tag${dateRemaining ? ` · noch ${dateRemaining} Tage` : ' · freier Lernmodus'}</p></div><button class="btn ghost" data-action="print-summary">Lernübersicht drucken</button></section>
    <div class="card"><div class="settings-grid">
      <div class="form-field"><label for="exam-date">Klassenarbeitsdatum (optional)</label><input id="exam-date" type="date" value="${escapeHtml(state.settings.examDate)}"></div>
      <div class="form-field"><label for="minutes-per-day">Verfügbare Lernminuten pro Tag</label><input id="minutes-per-day" type="number" min="10" max="300" step="5" value="${escapeHtml(state.settings.minutesPerDay)}"></div>
    </div>
    <p class="muted-copy">Wähle deine prüfungsrelevanten Themen. ${state.settings.examDate ? `Bis zum Termin am ${escapeHtml(state.settings.examDate)} kannst du deine Lernzeit planen.` : 'Ohne Datum lernst du im freien Modus.'}</p>
    <div class="check-list">${modules.map((item) => `<label class="check-row"><input type="checkbox" data-relevant="${item.id}" ${state.relevantModules.includes(item.id) ? 'checked' : ''}><span><strong>Modul ${item.id}: ${escapeHtml(item.title)}</strong><br>${item.level ? `<span class="tag orange">${item.level}</span>` : ''} <span class="muted-copy">${escapeHtml(item.focus)}</span></span></label>`).join('')}</div></div>
    <section class="section-head"><div><h2>Deine Themen</h2><p>Beginne mit einer Erklärung, bevor du dich abfragst.</p></div><span class="tag green">${focusModules.length} ausgewählt · ca. ${dailyMinutes} Min./Tag</span></section>
    <div class="module-list">${modules.map((item) => `<div class="module-row" role="button" tabindex="0" data-open-module="${item.id}"><span class="module-letter">${item.id}</span><span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.focus)} · ${moduleMastery(item.id)}% Wiederholungsstand</small></span>${item.level ? `<span class="tag orange">${item.level}</span>` : `<span class="tag">Modul ${item.id}</span>`}</div>`).join('')}</div>
    <section class="section-head"><div><h2>Zuletzt gelernt</h2><p>Deine zuletzt bearbeiteten Themen und die wichtigsten Werkzeuge.</p></div></section>
    <div class="grid three">
      <button class="card action-card" data-action="review-30"><h3>30-Minuten-Wiederholung</h3><p>Fokussiere dich auf markierte, fällige und zentrale Themen.</p></button>
      <button class="card action-card" data-action="open-exam"><h3>Probeklassenarbeit</h3><p>Drei Schwierigkeitsstufen und eine einstellbare Bearbeitungszeit.</p></button>
      <button class="card action-card" data-action="open-podcast"><h3>Podcast hören</h3><p>Transkripte mit live vorgelesenen deutschen Systemstimmen.</p></button>
    </div>`;
}

function moduleMastery(id) {
  const related = tasks.filter((task) => task.module === id);
  if (!related.length) return 0;
  const ratings = related.map((task) => state.attempts[task.id]?.interval || 0);
  return Math.round(ratings.reduce((sum, value) => sum + Math.min(value, 7) / 7, 0) / related.length * 100);
}

function renderLearn() {
  const module = moduleById(state.moduleId);
  const tierNames = { simple: 'Ganz einfach', exam: 'Klassenarbeitsniveau', deep: 'Vertiefung' };
  root.innerHTML = `${header(`MODUL ${module.id}${module.level ? ` · ${module.level.toUpperCase()}` : ''}`, escapeHtml(module.title), escapeHtml(module.goal))}
    <div class="lesson-layout"><article class="lesson-content">
      <div class="card"><div class="section-head" style="margin-top:0"><div><h2>Erst verstehen, dann anwenden</h2><p>Wähle die Erklärungsebene, die dir gerade hilft.</p></div></div>
        <div class="tier-tabs" role="tablist" aria-label="Erklärungsebene">${Object.entries(tierNames).map(([id, name]) => `<button role="tab" class="${state.tier === id ? 'active' : ''}" aria-selected="${state.tier === id}" data-tier="${id}">${name}</button>`).join('')}</div>
        <p>${escapeHtml(module[state.tier] || module.exam)}</p>
      </div>
      <div class="card"><h3>Der Einstieg: aus dem Alltag</h3><p>${escapeHtml(module.everyday)}</p></div>
      <div class="card"><h3>Fachbegriffe & Formeln</h3><div class="check-list">${module.terms.map((term) => `<div class="check-row">${escapeHtml(term)}</div>`).join('')}</div><div class="formula-list" style="margin-top:9px">${module.formula.map((line) => `<div class="formula">${escapeHtml(line)}</div>`).join('')}</div></div>
      <div class="card"><h3>Durchdachtes Beispiel</h3><p>${escapeHtml(module.example)}</p></div>
      <div class="notice"><strong>Typischer Denkfehler</strong><br>${escapeHtml(module.error)}</div>
      <div class="card"><h3>Kurz zusammengefasst</h3><p>${escapeHtml(module.summary)}</p></div>
      <div class="card"><h3>Dein Lernziel üben</h3><p>${escapeHtml(module.practice)}</p><button class="btn" data-open-task="${module.id.toLowerCase()}-01">Aufgabe zu Modul ${module.id} öffnen</button></div>
      <div class="card"><h3>Interaktive Veranschaulichung</h3><p>Verändere den Regler und beobachte den Zusammenhang. Die Skizze ist schematisch und dient dem qualitativen Verständnis.</p>${chartMarkup(module.id)}</div>
    </article>
    <aside class="lesson-aside">
      <div class="card"><h3>Module auswählen</h3><div class="module-list">${modules.map((item) => `<button class="module-row" data-open-module="${item.id}" style="text-align:left"><span class="module-letter">${item.id}</span><span><strong>${escapeHtml(item.title)}</strong><small>${moduleMastery(item.id)}% wiederholt</small></span></button>`).join('')}</div></div>
      <div class="card"><h3>Vernetzt lernen</h3><p>${escapeHtml(module.mindmap)}</p><button class="btn secondary" data-open-map="${module.id}">Passende Mindmap</button></div>
      <div class="card"><h3>Hör dir das Thema an</h3><p>Podcastfolge mit Transkript und live vorgelesenem Text.</p><button class="btn secondary" data-open-episode="${module.id}">Folge öffnen</button></div>
      <div class="notice"><strong>Quellenhinweis</strong><br>${escapeHtml(module.source)}</div>
    </aside></div>`;
}

function chartMarkup(moduleId) {
  const modes = [
    { id: 'demand', label: 'Nachfrage: Preisbewegung' },
    { id: 'demand-shift', label: 'Nachfrage: Kurvenverschiebung' },
    { id: 'goods', label: 'Substitute & Komplemente' },
    { id: 'elasticity', label: 'Elastizität & Steigung' },
    { id: 'revenue', label: 'Umsatzfläche' },
    { id: 'supply', label: 'Angebot' },
    { id: 'costs', label: 'Kostenverlauf' },
    { id: 'break-even', label: 'Gewinnschwelle' },
    { id: 'profit', label: 'Gewinnmaximum' },
    { id: 'market', label: 'Marktgleichgewicht' },
    { id: 'rents', label: 'Konsumenten- & Produzentenrente' }
  ];
  const defaultMode = moduleId === 'D' || moduleId === 'E' || moduleId === 'F' ? 'costs' : moduleId === 'G' ? 'supply' : moduleId === 'I' ? 'market' : 'demand';
  const initialMode = modes.some((mode) => mode.id === state.chart.mode) ? state.chart.mode : defaultMode;
  return `<div class="form-field"><label for="chart-mode">Darstellung wählen</label><select id="chart-mode">${modes.map((item) => `<option value="${item.id}" ${initialMode === item.id ? 'selected' : ''}>${item.label}</option>`).join('')}</select></div>
    <div class="chart-wrap" id="chart-svg">${drawChart(initialMode, state.chart.value)}</div>
    <div class="range-row"><label for="chart-slider">Preis / Einfluss verändern</label><input id="chart-slider" type="range" min="1" max="9" value="${Number(state.chart.value) || 5}"><output id="chart-output">${Number(state.chart.value) || 5}</output></div>
    <p id="chart-explanation" class="chart-caption">${chartExplanation(initialMode, state.chart.value)}</p>`;
}

function drawChart(mode, value) {
  const v = Number(value) || 5;
  const pY = 205 - v * 17.5;
  const common = `<line x1="52" y1="205" x2="412" y2="205" stroke="currentColor"/><line x1="52" y1="205" x2="52" y2="25" stroke="currentColor"/><text x="54" y="221" font-size="11">0</text><text x="380" y="221" font-size="11">${mode === 'profit' ? 'Menge (Stück)' : mode === 'costs' || mode === 'break-even' ? 'Menge (Stück)' : 'Menge (Stück)'}</text><text x="14" y="30" font-size="11">${mode === 'profit' ? 'Gewinn (€)' : mode === 'costs' || mode === 'break-even' ? 'Erlös / Kosten (€)' : 'Preis (€)'}</text>`;
  let curves = '';
  let overlays = '';
  if (mode === 'demand') curves = `<path d="M75 45 L380 190" fill="none" stroke="#18785d" stroke-width="4"/><text x="344" y="174" fill="#18785d" font-size="13">N</text>`;
  if (mode === 'demand') {
    const x = 75 + Math.max(0, Math.min(1, (pY - 45) / 145)) * 305;
    overlays = `<line x1="52" y1="${pY}" x2="412" y2="${pY}" stroke="#b74949" stroke-dasharray="6 5"/><circle cx="${x}" cy="${pY}" r="6" fill="#18785d"/><text x="${Math.min(x + 9, 365)}" y="${pY - 7}" fill="#18785d" font-size="11">Menge reagiert</text>`;
  }
  if (mode === 'demand-shift') {
    const shift = (v - 5) * 5;
    curves = `<path d="M75 45 L380 190" fill="none" stroke="#89958f" stroke-width="3" stroke-dasharray="7 5"/><path d="M${75 + shift} 45 L${380 + shift} 190" fill="none" stroke="#18785d" stroke-width="4"/><text x="${330 + shift}" y="174" fill="#18785d" font-size="13">N₂</text><text x="337" y="161" fill="#89958f" font-size="12">N₁</text>`;
    overlays = `<text x="110" y="30" fill="#18785d" font-size="11">${shift > 0 ? 'Nachfrage nach rechts' : shift < 0 ? 'Nachfrage nach links' : 'keine Verschiebung'}</text>`;
  }
  if (mode === 'goods') {
    const shift = (v - 5) * 5;
    const direction = shift > 0 ? 'rechts' : shift < 0 ? 'links' : 'keine';
    curves = `<path d="M75 45 L380 190" fill="none" stroke="#89958f" stroke-width="3" stroke-dasharray="7 5"/><path d="M${75 + shift} 45 L${380 + shift} 190" fill="none" stroke="#18785d" stroke-width="4"/><text x="344" y="174" fill="#18785d" font-size="12">N₂</text><text x="337" y="160" fill="#89958f" font-size="11">N₁</text>`;
    overlays = `<text x="75" y="30" fill="#18785d" font-size="11">${shift > 0 ? 'Substitute: Kurve nach rechts' : shift < 0 ? 'Komplemente: Kurve nach links' : 'keine Kurvenverschiebung'} (${direction})</text>`;
  }
  if (mode === 'elasticity') {
    const x = 75 + Math.max(0, Math.min(1, (pY - 45) / 145)) * 305;
    curves = `<path d="M75 45 L380 190" fill="none" stroke="#18785d" stroke-width="4"/><path d="M75 90 L380 150" fill="none" stroke="#c9773c" stroke-width="3"/><text x="349" y="179" fill="#18785d" font-size="12">N steiler</text><text x="350" y="142" fill="#c9773c" font-size="12">N flacher</text>`;
    overlays = `<line x1="52" y1="${pY}" x2="412" y2="${pY}" stroke="#b74949" stroke-dasharray="6 5"/><circle cx="${x}" cy="${pY}" r="5" fill="#18785d"/>`;
  }
  if (mode === 'revenue') {
    const price = v * 0.15;
    const quantity = Math.max(0, 12 - 10 * price);
    const x = 52 + quantity / 12 * 350;
    const y = 205 - price / 1.5 * 170;
    curves = `<path d="M75 35 L380 205" fill="none" stroke="#18785d" stroke-width="4"/><text x="345" y="185" fill="#18785d" font-size="13">N</text>`;
    overlays = `<rect x="52" y="${y}" width="${Math.max(0, x - 52)}" height="${205 - y}" fill="#18785d" opacity=".2"/><line x1="52" y1="${y}" x2="${x}" y2="${y}" stroke="#18785d" stroke-width="2"/><line x1="${x}" y1="${y}" x2="${x}" y2="205" stroke="#18785d" stroke-width="2"/><text x="60" y="${Math.max(38, y - 7)}" fill="#18785d" font-size="11">E = ${price.toFixed(2)} × ${quantity.toFixed(1)} = ${(price * quantity).toFixed(2)} €</text>`;
  }
  if (mode === 'supply') {
    const x = 75 + Math.max(0, Math.min(1, (190 - pY) / 145)) * 305;
    curves = `<path d="M75 190 L380 45" fill="none" stroke="#c9773c" stroke-width="4"/><text x="346" y="68" fill="#c9773c" font-size="13">A</text>`;
    overlays = `<circle cx="${x}" cy="${pY}" r="6" fill="#c9773c"/><text x="${Math.min(x + 8, 360)}" y="${pY - 7}" fill="#c9773c" font-size="10">Mengenanpassung</text>`;
  }
  if (mode === 'market' || mode === 'rents') {
    curves = `<path d="M75 45 L380 190" fill="none" stroke="#18785d" stroke-width="4"/><path d="M75 190 L380 45" fill="none" stroke="#c9773c" stroke-width="4"/><text x="350" y="176" fill="#18785d" font-size="12">N</text><text x="350" y="58" fill="#c9773c" font-size="12">A</text>`;
    overlays = mode === 'rents'
      ? `<polygon points="75,45 227.5,117.5 75,117.5" fill="#18785d" opacity=".2"/><polygon points="75,190 227.5,117.5 75,117.5" fill="#c9773c" opacity=".22"/><line x1="52" y1="117.5" x2="412" y2="117.5" stroke="#b74949" stroke-dasharray="6 5"/><circle cx="227.5" cy="117.5" r="6" fill="#b74949"/><text x="82" y="83" fill="#18785d" font-size="11">KR = 1.250 €</text><text x="82" y="169" fill="#c9773c" font-size="11">PR = 1.250 €</text><line x1="52" y1="${pY}" x2="412" y2="${pY}" stroke="#b74949" stroke-width="2"/>`
      : `<circle cx="227.5" cy="117.5" r="6" fill="#b74949"/><text x="240" y="112" font-size="11">Gleichgewicht</text><line x1="52" y1="${pY}" x2="412" y2="${pY}" stroke="#b74949" stroke-dasharray="6 5"/>`;
  }
  if (mode === 'costs') {
    const x = 75 + v / 10 * 305;
    const y = 180 - v * 14;
    curves = `<path d="M75 180 C155 165 205 136 250 104 S335 48 380 36" fill="none" stroke="#18785d" stroke-width="4"/><path d="M75 198 C155 189 205 160 250 132 S335 82 380 72" fill="none" stroke="#c9773c" stroke-width="3" stroke-dasharray="7 4"/><text x="344" y="58" fill="#18785d" font-size="12">K(x)</text><text x="344" y="90" fill="#c9773c" font-size="12">Kᵥ(x)</text>`;
    overlays = `<line x1="${x}" y1="205" x2="${x}" y2="${y}" stroke="#b74949" stroke-dasharray="5 4"/><circle cx="${x}" cy="${y}" r="5" fill="#b74949"/><text x="${Math.min(x + 7, 365)}" y="${y - 7}" fill="#b74949" font-size="10">Ausbringung</text>`;
  }
  if (mode === 'break-even') {
    const price = v / 5;
    const xBreak = price > 0.5 ? 150 / (price - 0.5) : null;
    const yCost = (quantity) => 205 - (150 + 0.5 * quantity) / 1500 * 170;
    const yRevenue = (quantity) => 205 - price * quantity / 1500 * 170;
    curves = `<path d="M52 ${yCost(0)} L400 ${yCost(1000)}" fill="none" stroke="#c9773c" stroke-width="4"/><path d="M52 205 L400 ${yRevenue(1000)}" fill="none" stroke="#18785d" stroke-width="4"/><text x="365" y="${yCost(1000) - 7}" fill="#c9773c" font-size="12">K</text><text x="365" y="${yRevenue(1000) - 7}" fill="#18785d" font-size="12">E</text>`;
    if (xBreak && xBreak <= 1000) {
      const x = 52 + xBreak / 1000 * 348;
      const y = yRevenue(xBreak);
      overlays = `<line x1="${x}" y1="205" x2="${x}" y2="${y}" stroke="#b74949" stroke-dasharray="5 4"/><circle cx="${x}" cy="${y}" r="6" fill="#b74949"/><text x="${Math.min(x + 8, 320)}" y="${y - 8}" fill="#b74949" font-size="11">x_BE ≈ ${Math.round(xBreak)}</text>`;
    } else overlays = `<text x="85" y="48" fill="#b74949" font-size="11">p=${price.toFixed(1)} €: kein Break-even bis Kapazität</text>`;
  }
  if (mode === 'profit') {
    const xValue = (x) => 52 + x / 1000 * 348;
    const yValue = (x) => 205 - ((-150 + 0.003 * x * x - 0.000004 * x * x * x) + 1200) / 1400 * 170;
    const points = Array.from({ length: 41 }, (_, i) => i * 25).map((x, i) => `${i === 0 ? 'M' : 'L'}${xValue(x)} ${yValue(x)}`).join(' ');
    const selectedQuantity = v * 100;
    const selectedProfit = -150 + 0.003 * selectedQuantity * selectedQuantity - 0.000004 * selectedQuantity * selectedQuantity * selectedQuantity;
    curves = `<path d="${points}" fill="none" stroke="#18785d" stroke-width="4"/><line x1="52" y1="${yValue(0)}" x2="400" y2="${yValue(0)}" stroke="currentColor" opacity=".45"/><text x="365" y="${yValue(1000) - 8}" fill="#18785d" font-size="12">G(x)</text>`;
    overlays = `<line x1="${xValue(selectedQuantity)}" y1="205" x2="${xValue(selectedQuantity)}" y2="${yValue(selectedQuantity)}" stroke="#c9773c" stroke-dasharray="5 4"/><circle cx="${xValue(selectedQuantity)}" cy="${yValue(selectedQuantity)}" r="6" fill="#c9773c"/><text x="${Math.min(xValue(selectedQuantity) + 8, 320)}" y="${yValue(selectedQuantity) - 9}" fill="#c9773c" font-size="11">G=${selectedProfit.toFixed(0)} € bei ${selectedQuantity}</text>`;
  }
  const line = ['demand', 'supply'].includes(mode) ? `<line x1="52" y1="${pY}" x2="412" y2="${pY}" stroke="#b74949" stroke-dasharray="6 5"/><text x="58" y="${pY - 5}" fill="#b74949" font-size="11">p=${(v / 5).toFixed(1)} €</text>` : '';
  return `<svg viewBox="0 0 430 235" role="img" aria-label="${modeLabel(mode)} mit Achsen und Kurven">${[60, 105, 150, 195].map((y) => `<line x1="52" y1="${y}" x2="410" y2="${y}" stroke="currentColor" opacity=".12"/>`).join('')}${common}${curves}${line}${overlays}</svg>`;
}

function modeLabel(mode) {
  return ({
    demand: 'Nachfragekurve mit interaktiver Preisbewegung', 'demand-shift': 'Nachfragekurve vor und nach einer Verschiebung',
    goods: 'Nachfrageverschiebungen bei Substituten und Komplementen',
    elasticity: 'Steile und flache Nachfragekurve zum Elastizitätsvergleich', revenue: 'Umsatz als Rechteck aus Preis und Menge',
    supply: 'Angebotskurve: Preis senkrecht, Menge waagerecht', costs: 'Schematische Gesamt- und variable Kosten',
    'break-even': 'Erlös- und Kostenlinien mit Gewinnschwelle', profit: 'Schematische Gewinnkurve mit Gewinnmaximum',
    market: 'Angebot und Nachfrage mit Gleichgewicht', rents: 'Konsumenten- und Produzentenrenten als Flächen'
  })[mode] || 'Interaktive volkswirtschaftliche Grafik';
}

function chartExplanation(mode, value) {
  const v = Number(value) || 5;
  const price = v / 5;
  if (mode === 'costs') return `Der Regler verschiebt die betrachtete Ausbringungsmenge. Gesamtkosten K(x) enthalten Fix- und variable Kosten; Kᵥ(x) zeigt nur die variablen Gesamtkosten. Die Verläufe sind schematisch.`;
  if (mode === 'demand') return `Der Preisindikator bewegt sich; dadurch ändert sich die nachgefragte Menge auf derselben Kurve. Andere Nachfragefaktoren würden die Kurve verschieben. Reglerwert ${v}.`;
  if (mode === 'demand-shift') return `Der Regler zeigt eine Nachfrageverschiebung: Bei jedem Preis ändert sich die nachgefragte Menge. Ursache könnte zum Beispiel ein Trend oder eine Einkommensänderung sein.`;
  if (mode === 'goods') return v > 5
    ? 'Bei einem höheren Preis eines Substituts steigt typischerweise die Nachfrage nach dem betrachteten Gut; die Kurve verschiebt sich nach rechts.'
    : v < 5
      ? 'Bei einem höheren Preis eines Komplements sinkt typischerweise die Nachfrage nach dem betrachteten Gut; die Kurve verschiebt sich nach links.'
      : 'Bei unverändertem Preis des anderen Gutes bleibt die Nachfragekurve hier zunächst unverändert.';
  if (mode === 'elasticity') return `Steigung und Elastizität sind nicht dasselbe. Die Grafik vergleicht steile und flache lineare Nachfragekurven; die Elastizität hängt zusätzlich vom betrachteten Punkt und den relativen Änderungen ab.`;
  if (mode === 'revenue') {
    const p = v * 0.15;
    const x = Math.max(0, 12 - 10 * p);
    return `Bei p = ${p.toFixed(2)} € und x = ${x.toFixed(1)} Stück beträgt E = p·x = ${(p * x).toFixed(2)} €. Das grün markierte Rechteck veranschaulicht Preis mal Menge.`;
  }
  if (mode === 'supply') return `Eine Preisänderung bewegt die angebotene Menge entlang der Kurve. Sinkende Produktionskosten oder neue Technik würden dagegen das gesamte Angebot verschieben. Reglerwert ${v}.`;
  if (mode === 'break-even') return `Der Regler setzt einen Beispielpreis von ${price.toFixed(1)} €; die Linien vergleichen E(x)=p·x mit K(x)=150+0,50x. Wo sie sich schneiden, ist der Gewinn null.`;
  if (mode === 'profit') return `Der Regler markiert x = ${v * 100} Stück mit Gewinn G ≈ ${(-150 + 0.003 * (v * 100) ** 2 - 0.000004 * (v * 100) ** 3).toFixed(0)} €. Das Beispiel hat bei 500 Stück einen Gewinn von 100 €; prüfe weiterhin Kapazität und Randpunkte.`;
  if (mode === 'rents') return `Für das lineare Beispiel betragen die Rentenflächen im Gleichgewicht jeweils 1.250 €. Der rote Linienregler verändert den Vergleichspreis; Produzentenrente bleibt von Gewinn verschieden, wenn Fixkosten anfallen.`;
  return `Im Marktmodell liegt das Gleichgewicht bei p = 1 €. Der rote Preisindikator steht bei etwa ${price.toFixed(1)} €: darüber entsteht typischerweise Angebotsüberschuss, darunter Nachfrageüberschuss.`;
}

function renderPractice() {
  const task = taskById(state.taskId);
  const isObjective = ['choice', 'truefalse', 'multi', 'numeric'].includes(task.type);
  const attempt = state.attempts[task.id] || {};
  const hasSolution = state.solutionShown === task.id;
  const selectedAnswer = state.answerDraft?.taskId === task.id ? state.answerDraft.value : '';
  const candidates = state.practiceDueOnly ? dueTasks() : tasks;
  const reviewNotice = state.review30Until
    ? `<div class="notice review-notice"><strong>30-Minuten-Wiederholung aktiv</strong><br><span id="review-timer"></span> · Bearbeite fällige und unsichere Themen in deinem Tempo. <button class="text-button" data-action="stop-review">Modus beenden</button></div>`
    : '';
  root.innerHTML = `${header('ÜBEN & WIEDERHOLEN', 'Wissen aktiv anwenden', 'Antworte zuerst selbst. Bei offenen Antworten bewertest du dich mit dem Erwartungshorizont – der Trainer behauptet keine automatische Benotung per Stichwortvergleich.')}
    ${reviewNotice}
    <div class="grid two" style="margin-top:18px"><div class="card"><label for="task-select">Aufgabe auswählen (${tasks.length} insgesamt)</label><select id="task-select">${candidates.length ? candidates.map((item) => `<option value="${item.id}" ${item.id === task.id ? 'selected' : ''}>${item.id.toUpperCase()} · ${escapeHtml(item.topic)} · ${escapeHtml(item.skill)}</option>`).join('') : `<option value="">Keine fälligen Aufgaben</option>`}</select>
      <div class="button-row"><button class="btn secondary" data-action="practice-all">Alle Aufgaben</button><button class="btn secondary" data-action="practice-due">Nur fällige (${dueTasks().length})</button></div></div>
      <div class="card"><h3>Wiederholsystem</h3><p>Selbst eingeschätzte richtige Antworten erscheinen nach 1, 3 und 7 Tagen erneut. Unsichere oder falsche Antworten kommen früher zurück. Fälligkeiten werden lokal gespeichert.</p><span class="tag green">${dueTasks().length} jetzt fällig</span></div></div>
    ${task ? `<article class="quiz-card card"><div class="question-meta"><span class="tag">${escapeHtml(task.topic)}</span><span class="tag">${escapeHtml(task.afb)}</span><span class="tag">${escapeHtml(task.difficulty)}</span><span class="tag">${escapeHtml(task.skill)}</span></div>
      <div class="question-text">${escapeHtml(task.prompt)}</div><div class="answer-area">
      ${task.type === 'choice' || task.type === 'truefalse' ? `<div class="choice-list">${task.choices.map((choice, index) => `<label class="choice"><input type="radio" name="task-answer" value="${index}" ${String(typeof selectedAnswer === 'object' ? selectedAnswer?.choice : selectedAnswer) === String(index) ? 'checked' : ''}> <span>${escapeHtml(choice)}</span></label>`).join('')}</div>${task.type === 'truefalse' ? `<label for="reason-input">Deine Begründung</label><textarea id="reason-input" rows="2" placeholder="Begründe kurz mit dem Fachzusammenhang …">${escapeHtml(selectedAnswer?.reason || '')}</textarea>` : ''}` :
        task.type === 'multi' ? `<div class="choice-list">${task.choices.map((choice, index) => `<label class="choice"><input type="checkbox" name="task-answer" value="${index}" ${Array.isArray(selectedAnswer) && selectedAnswer.includes(index) ? 'checked' : ''}> <span>${escapeHtml(choice)}</span></label>`).join('')}</div>` :
        task.type === 'numeric' ? `<label for="answer-input">Zahl eingeben (${escapeHtml(task.unit || '')})</label><input id="answer-input" type="text" inputmode="decimal" value="${escapeHtml(selectedAnswer)}" placeholder="Deine Zahl, z. B. 1,25">` :
        `<label for="answer-input">Deine Antwort${task.type === 'fill' ? ' (Lückentext in eigenen Worten)' : ''}</label><textarea id="answer-input" rows="4" placeholder="Schreibe deinen Rechenweg oder deine Erklärung auf …">${escapeHtml(selectedAnswer)}</textarea>`}
      <div class="button-row"><button class="btn secondary" data-action="hint">Hinweis ${state.hintLevel ? `(${state.hintLevel}/2)` : 'anfordern'}</button><button class="btn" data-action="${hasSolution ? isObjective ? 'next-task' : 'assessment' : 'check-answer'}">${hasSolution && isObjective ? 'Nächste Aufgabe' : isObjective ? 'Antwort prüfen' : hasSolution ? 'Selbsteinschätzung öffnen' : 'Antwort ansehen & vergleichen'}</button><button class="btn ghost" data-action="favorite" data-task="${task.id}">${state.favorites.includes(task.id) ? '★ Gespeichert' : '☆ Merken'}</button></div>
      ${state.hintLevel ? `<div class="hint-box"><strong>Hinweis ${state.hintLevel}:</strong> ${escapeHtml(state.hintLevel === 1 ? task.hint : task.expected)}</div>` : ''}
      ${hasSolution ? `<div class="feedback ${isObjective && state.lastCorrect === false ? 'incorrect' : ''}"><strong>${isObjective ? state.lastCorrect ? 'Richtig' : 'Noch nicht richtig' : 'Musterlösung / Erwartungsbild'}</strong><br>${escapeHtml(task.solution)}${isObjective ? '' : `<div class="check-list" style="margin-top:10px">${['Ich habe den Fachbegriff korrekt verwendet.', 'Ich habe den Zusammenhang nachvollziehbar erklärt oder gerechnet.', 'Ich habe Einheiten, Annahmen und Ergebnis gedeutet.'].map((item) => `<label class="check-row"><input type="checkbox" class="self-criterion"> ${item}</label>`).join('')}</div><p>Wie sicher warst du?</p><div class="button-row"><button class="btn" data-action="rate-correct" data-task="${task.id}">Sicher richtig</button><button class="btn secondary" data-action="rate-unsure" data-task="${task.id}">Noch unsicher</button><button class="btn secondary" data-action="rate-wrong" data-task="${task.id}">Falsch / wiederholen</button></div>`}</div>` : ''}
      ${attempt.attempts ? `<p class="muted-copy">Schon ${attempt.attempts}× bearbeitet · nächste Wiederholung: ${escapeHtml(attempt.due || 'noch nicht terminiert')}</p>` : ''}
      </div></article>` : `<div class="empty-state">Keine Aufgaben ausgewählt. Wechsle zu allen Aufgaben.</div>`}
    <div class="button-row" style="justify-content:center"><button class="btn secondary" data-action="next-task">Nächste passende Aufgabe →</button></div>`;
  updateReviewClock();
}

function updateReviewClock() {
  clearInterval(reviewClock);
  if (!state.review30Until || state.view !== 'practice') return;
  const update = () => {
    const remaining = Math.max(0, Math.ceil((state.review30Until - Date.now()) / 1000));
    const timer = document.querySelector('#review-timer');
    if (timer) timer.textContent = `Noch ${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
    if (!remaining) {
      clearInterval(reviewClock);
      delete state.review30Until;
      saveState();
      notify('Deine 30-Minuten-Wiederholung ist beendet.');
      renderPractice();
    }
  };
  update();
  reviewClock = setInterval(update, 1000);
}

function renderMaps() {
  const map = mindmaps.find((item) => item.id === state.mapId) || mindmaps[0];
  root.innerHTML = `${header('ZUSAMMENHÄNGE SEHEN', 'Mindmaps für vernetztes Lernen', 'Öffne Äste, lies Definition und Beispiel und springe direkt zur passenden Lektion. Die Struktur bleibt auch als Text zugänglich.')}
    <div class="map-layout"><nav class="map-menu" aria-label="Mindmap auswählen">${mindmaps.map((item) => `<button class="${item.id === map.id ? 'active' : ''}" data-map="${item.id}">${escapeHtml(item.title)}</button>`).join('')}</nav>
      <section class="card"><div class="mindmap"><div class="mindmap-root">${escapeHtml(map.root)}</div>
        ${map.branches.map((node) => `<details class="map-branch"><summary>${escapeHtml(node.label)} <span class="muted-copy">— ${escapeHtml(node.detail)}</span></summary><div class="map-branch-content"><div class="map-node"><strong>Verbindung</strong><p>${escapeHtml(node.detail)}</p></div><div class="map-node"><strong>Beispiel</strong><p>${escapeHtml(node.example)}</p></div><div class="map-node"><strong>Weiterlernen</strong><p>Passend: Modul ${node.module} · ${escapeHtml(moduleById(node.module).title)}</p><button data-open-module="${node.module}">Lektion öffnen →</button></div></div></details>`).join('')}
      </div></section></div>`;
}

function renderPodcasts() {
  const episode = episodes.find((item) => item.id === state.podcast.id) || episodes[0];
  const paragraphs = episode.text.split(/\n\n+/);
  const completed = state.podcast.completed.includes(episode.id);
  const approximateMinutes = Math.ceil(episode.text.trim().split(/\s+/).length / 130);
  root.innerHTML = `${header('HÖREN & MITDENKEN', 'Podcasts für unterwegs und zum Wiederholen', 'Lass den Text von einer verfügbaren deutschen Systemstimme vorlesen oder lies das vollständige Transkript. Es werden keine vorgetäuschten Audiodateien angeboten.')}
    <div class="notice"><strong>Hinweis zur Stimme</strong><br>Die Vorlesefunktion nutzt die Speech Synthesis API des Browsers. Verfügbare deutsche Stimmen und ihre Natürlichkeit hängen von deinem Gerät und Browser ab. Es gibt hier keine gespeicherten Audiodateien oder kostenpflichtige TTS-Anbindung.</div>
    <div class="podcast-layout"><div class="episode-list">${episodes.map((item, index) => `<button class="episode-button ${item.id === episode.id ? 'active' : ''}" data-episode="${item.id}"><strong>${index + 1}. ${escapeHtml(item.title)}</strong><small>${escapeHtml(item.style)} · Modul ${item.module} ${state.podcast.completed.includes(item.id) ? '· gehört' : ''}</small></button>`).join('')}</div>
      <article><div class="card"><p class="eyebrow">${escapeHtml(episode.style)} · MODUL ${episode.module} · CA. ${approximateMinutes} MIN.</p><h2>${escapeHtml(episode.title)}</h2><p class="muted-copy">Leitfrage: ${escapeHtml(moduleById(episode.module).goal)}</p><div class="player">
        <div class="progress-track"><span id="audio-progress" style="width:${Math.round((state.podcast.chapter / Math.max(1, paragraphs.length)) * 100)}%"></span></div>
        <div class="player-controls"><button class="btn" data-action="${speechActive ? 'pause-audio' : 'play-audio'}">${speechActive ? 'Pausieren' : '▶ Vorlesen'}</button><button class="btn secondary" data-action="prev-chapter">← Abschnitt</button><button class="btn secondary" data-action="next-chapter">Abschnitt →</button>
          <label class="sr-only" for="chapter-select">Kapitel auswählen</label><select id="chapter-select">${paragraphs.map((_, index) => `<option value="${index}" ${index === state.podcast.chapter ? 'selected' : ''}>Abschnitt ${index + 1}</option>`).join('')}</select>
          <label class="sr-only" for="speed-select">Sprechgeschwindigkeit</label><select id="speed-select">${[0.75, 0.9, 1, 1.1, 1.25, 1.5].map((speed) => `<option value="${speed}" ${Number(state.podcast.speed) === speed ? 'selected' : ''}>${speed}×</option>`).join('')}</select>
          <label class="sr-only" for="voice-select">Systemstimme</label><select id="voice-select"><option value="">Automatische deutsche Stimme</option>${voices.filter((voice) => voice.lang.toLowerCase().startsWith('de')).map((voice) => `<option value="${escapeHtml(voice.name)}" ${state.podcast.voice === voice.name ? 'selected' : ''}>${escapeHtml(voice.name)}</option>`).join('')}</select></div>
        <p class="muted-copy">${voices.filter((voice) => voice.lang.toLowerCase().startsWith('de')).length ? `${voices.filter((voice) => voice.lang.toLowerCase().startsWith('de')).length} deutsche Systemstimme(n) gefunden.` : 'Keine deutsche Systemstimme gefunden. Prüfe die Stimmeinstellungen deines Geräts.'} · ${paragraphs.length} Textabschnitte ${completed ? '· als gehört markiert' : ''}</p>
      </div><div class="button-row"><button class="btn secondary" data-action="mark-episode">Folge als gehört markieren</button><button class="btn ghost" data-open-module="${episode.module}">Passende Lektion öffnen →</button></div></div>
      <div class="transcript" aria-label="Vollständiges Podcast-Transkript">${escapeHtml(episode.text)}</div></article></div>`;
}

function renderExam() {
  if (state.exam?.finished) return renderExamResult();
  if (state.exam?.startedAt) return renderActiveExam();
  root.innerHTML = `${header('PRÜFUNGSTRAINING', 'Probeklassenarbeiten', 'Arbeite mit Zeitlimit und transparenten Kriterien. Offene Antworten werden nicht automatisch durch Stichwortvergleich benotet.')}
    <div class="grid three" style="margin-top:20px">${exams.map((exam) => `<div class="card"><p class="eyebrow">${exam.level.toUpperCase()}</p><h2>${escapeHtml(exam.title)}</h2><p>${exam.ids.length} Aufgaben · Wissen, Rechnen, Diagramme und Transfer je nach Niveau.</p><button class="btn" data-start-exam="${exam.id}">Prüfung vorbereiten</button></div>`).join('')}</div>
    <div class="card" style="margin-top:15px"><h3>So wird ausgewertet</h3><p>Die Bearbeitungszeit ist voreingestellt auf 60 Minuten, aber anpassbar. Anschließend vergleichst du Antworten mit Musterlösungen und einem transparenten Erwartungsbild. Deine Selbsteinschätzung ist keine offizielle Schulnote; ein Notenschlüssel deiner Schule kann abweichen.</p></div>`;
}

function renderActiveExam() {
  const exam = exams.find((item) => item.id === state.exam.id) || exams[0];
  const secondsLeft = Math.max(0, Math.ceil((state.exam.startedAt + state.exam.duration * 60000 - Date.now()) / 1000));
  const selected = exam.ids.map(taskById);
  root.innerHTML = `${header(`${exam.level.toUpperCase()} · ${Math.ceil(secondsLeft / 60)} MIN. ÜBRIG`, exam.title, 'Beantworte die Aufgaben zuerst selbst. Du kannst innerhalb der Bearbeitungszeit zurückspringen und Antworten anpassen.')}
    <div class="notice"><strong>Transparenz</strong><br>Die Punkte und Auswertung sind ein Übungsschlüssel, kein offizieller Notenschlüssel. Musterlösungen und Erwartungskriterien erscheinen nach Abgabe.</div>
    <div class="button-row"><span class="tag">${selected.length} Aufgaben · ${state.exam.duration} Minuten</span><button class="btn secondary" data-action="finish-exam">Abgeben und auswerten</button></div>
    ${selected.map((task, index) => `<section class="exam-task"><div class="question-meta"><span class="tag">Aufgabe ${index + 1}</span><span class="tag">3 Übungspunkte</span><span class="tag">${escapeHtml(task.afb)}</span><span class="tag">${escapeHtml(task.topic)}</span></div><h3>${escapeHtml(task.prompt)}</h3><textarea data-exam-answer="${task.id}" placeholder="Deine Antwort mit Rechenweg …">${escapeHtml(state.exam.answers?.[task.id] || '')}</textarea></section>`).join('')}
    <button class="btn" data-action="finish-exam">Abgeben und auswerten</button>`;
  if (secondsLeft <= 0) {
    finishExam();
  } else {
    clearTimeout(window.examTimer);
    window.examTimer = setTimeout(() => renderActiveExam(), 15000);
  }
}

function renderExamResult() {
  const exam = exams.find((item) => item.id === state.exam.id) || exams[0];
  const selected = exam.ids.map(taskById);
  const scores = state.exam.scores || {};
  const total = Object.values(scores).reduce((sum, score) => sum + score, 0);
  const max = selected.length * 3;
  const byModule = [...new Set(selected.map((item) => item.module))].map((id) => {
    const list = selected.filter((item) => item.module === id);
    const value = list.reduce((sum, item) => sum + (scores[item.id] || 0), 0);
    return `<div class="module-row"><span class="module-letter">${id}</span><span><strong>${escapeHtml(moduleById(id).title)}</strong><small>${value} / ${list.length * 3} Selbsteinschätzungspunkte</small></span><button class="btn ghost" data-open-module="${id}">Wiederholen</button></div>`;
  }).join('');
  root.innerHTML = `${header('AUSWERTUNG', 'Deine Probeklassenarbeit ist ausgewertet', 'Vergleiche jede Antwort sorgfältig mit dem Erwartungsbild. Die Punkte beruhen auf deiner eigenen transparenten Einschätzung, nicht auf automatischer Stichwortkorrektur.')}
    <div class="exam-result"><h2>${total} / ${max} Selbsteinschätzungspunkte</h2><p>Das ist ein Übungswert, keine offizielle Note. Prüfe die für dich markierten Themen und wiederhole sie gezielt.</p></div>
    <section class="section-head"><div><h2>Auswertung nach Themen</h2><p>Markiere Schwächen als Wiederholungsthemen.</p></div></section><div class="module-list">${byModule}</div>
    <section class="section-head"><div><h2>Musterlösungen & Erwartungshorizonte</h2><p>Vergleiche Rechenweg, Begriff, Begründung und Deutung.</p></div></section>
    ${selected.map((task, index) => `<details class="exam-task"><summary><strong>Aufgabe ${index + 1}: ${escapeHtml(task.skill)}</strong> · ${scores[task.id] || 0}/3 Punkte</summary><p>${escapeHtml(task.prompt)}</p><p><strong>Deine Antwort:</strong> ${escapeHtml(state.exam.answers?.[task.id] || 'Keine Antwort eingetragen.')}</p><p><strong>Musterlösung:</strong> ${escapeHtml(task.solution)}</p><div class="segmented">${[0, 1, 2, 3].map((n) => `<button class="${scores[task.id] === n ? 'active' : ''}" data-action="score" data-score="${n}" data-score-task="${task.id}">${n} Punkte</button>`).join('')}</div></details>`).join('')}
    <div class="button-row"><button class="btn secondary" data-action="new-exam">Neue Probeklassenarbeit</button><button class="btn" data-action="review-30">Schwächen gezielt wiederholen</button></div>`;
}

function renderReference() {
  const filter = safeText(state.referenceSearch || '', 100).trim().toLowerCase();
  const terms = glossary.filter((item) => `${item.term} ${item.definition}`.toLowerCase().includes(filter));
  root.innerHTML = `${header('NACHschlagen', 'Formeln & Glossar', 'Suche Fachbegriffe und Formeln. Achte auf Voraussetzungen, Einheiten und die im Themenplan verwendete Methode.')}
    <div class="section-head"><div><h2>Formelsammlung</h2><p>Bedeutung, Voraussetzungen und Stolperstellen</p></div><button class="btn secondary" data-action="print-summary">Drucken</button></div>
    <div class="card"><div class="formula-list">${formulas.map((item) => `<div class="formula-row"><div><strong>${escapeHtml(item.name)}</strong><br><code>${escapeHtml(item.formula)}</code></div><span>${escapeHtml(item.note)}</span></div>`).join('')}</div></div>
    <div class="section-head"><div><h2>Typische Verwechslungen</h2><p>Halte diese Unterschiede auseinander.</p></div></div>
    <div class="grid two"><div class="card"><h3>Kurven & Veränderungen</h3><p>Eigener Preis → Bewegung auf der Kurve. Einkommen, Kosten, Technik, Erwartungen oder Zahl der Marktteilnehmer → Verschiebung.</p></div><div class="card"><h3>Größen & Einheiten</h3><p>Gesamtkosten ≠ Stückkosten ≠ Grenzkosten. Variable Gesamtkosten ≠ variable Stückkosten. Produzentenrente ≠ Gewinn.</p></div><div class="card"><h3>Zeithorizonte</h3><p>Betriebsminimum/k_v → kurzfristige Preisuntergrenze. Betriebsoptimum/k → langfristige Preisuntergrenze.</p></div><div class="card"><h3>Elastizität</h3><p>Diskrete Änderung mit Ausgangswerten: nicht mit Mittelpunkt- oder Punktelastizität vermischen. Bei großen Preisänderungen Umsatz konkret berechnen.</p></div></div>
    <div class="section-head"><div><h2>Das muss ich können</h2><p>Markiere Lernziele, die du sicher erklären oder anwenden kannst.</p></div></div>
    <div class="card"><div class="check-list">${modules.map((item) => `<label class="check-row"><input type="checkbox" data-must-know="${item.id}" ${state.mustKnow?.[item.id] ? 'checked' : ''}><span><strong>Modul ${item.id}: ${escapeHtml(item.goal)}</strong></span></label>`).join('')}</div></div>
    <div class="section-head"><div><h2>Glossar</h2><p>${terms.length} von ${glossary.length} Einträgen</p></div><div class="search-box"><label for="glossary-search">Glossar durchsuchen</label><input class="search-input" id="glossary-search" type="search" value="${escapeHtml(state.referenceSearch || '')}" placeholder="Begriff oder Erklärung …"></div></div>
    <div class="glossary-list">${terms.length ? terms.map((item) => `<article class="glossary-entry"><strong>${escapeHtml(item.term)}</strong><p>${escapeHtml(item.definition)}</p></article>`).join('') : '<div class="empty-state">Kein passender Eintrag gefunden.</div>'}</div>`;
}

function renderProgress() {
  const attempted = Object.keys(state.attempts).length;
  const completedEpisodes = state.podcast.completed.length;
  const favorites = state.favorites.map(taskById);
  const wrongTopics = [...new Set(Object.entries(state.attempts).filter(([, value]) => value.lastRating === 'wrong' || value.lastRating === 'unsure').map(([id]) => taskById(id).module))];
  root.innerHTML = `${header('DEIN FORTSCHRITT', 'Lernen, das sich an dich erinnert', 'Alle Lernstände, Fälligkeiten und Einstellungen liegen lokal in diesem Browser. Exportiere regelmäßig eine Sicherung, wenn du den Browser wechselst.')}
    <div class="grid four" style="margin-top:19px"><div class="card"><div class="stat">${attempted}</div><div class="stat-label">Aufgaben bearbeitet</div></div><div class="card"><div class="stat">${dueTasks().length}</div><div class="stat-label">Wiederholungen fällig</div></div><div class="card"><div class="stat">${completedEpisodes}</div><div class="stat-label">Podcastfolgen markiert</div></div><div class="card"><div class="stat">${state.favorites.length}</div><div class="stat-label">Lieblingsaufgaben</div></div></div>
    <section class="section-head"><div><h2>Themenstand</h2><p>Der Stand basiert auf Wiederholungsabständen und deiner Selbsteinschätzung, nicht auf einer offiziellen Note.</p></div></section>
    <div class="module-list">${modules.map((item) => `<div class="module-row"><span class="module-letter">${item.id}</span><span><strong>${escapeHtml(item.title)}</strong><small>${moduleMastery(item.id)}% Wiederholungsstand · ${tasks.filter((task) => task.module === item.id && state.attempts[task.id]).length}/${tasks.filter((task) => task.module === item.id).length} Aufgaben bearbeitet</small><span class="progress-track"><span style="width:${moduleMastery(item.id)}%"></span></span></span><button class="btn ghost" data-open-module="${item.id}">Lernen</button></div>`).join('')}</div>
    <section class="section-head"><div><h2>Themen, die du wiederholen möchtest</h2><p>Fällige Aufgaben werden im Lernplan priorisiert.</p></div></section>
    ${wrongTopics.length ? `<div class="grid three">${wrongTopics.map((id) => `<button class="card" data-open-module="${id}"><h3>Modul ${id}: ${escapeHtml(moduleById(id).title)}</h3><p>Unsichere oder falsche Antworten – Lektion erneut ansehen.</p></button>`).join('')}</div>` : '<div class="empty-state">Noch keine unsicheren Themen markiert. Bei offenen Aufgaben nutzt du deine Selbsteinschätzung.</div>'}
    <section class="section-head"><div><h2>Favoriten</h2><p>Aufgaben, die du dir gemerkt hast.</p></div></section>
    ${favorites.length ? `<div class="module-list">${favorites.map((task) => `<button class="module-row" data-open-task="${task.id}"><span class="module-letter">★</span><span><strong>${escapeHtml(task.topic)}</strong><small>${escapeHtml(task.prompt)}</small></span><span class="tag">${task.afb}</span></button>`).join('')}</div>` : '<div class="empty-state">Mit ☆ Merken kannst du Aufgaben hier ablegen.</div>'}
    <section class="section-head"><div><h2>Deine Daten verwalten</h2><p>Du brauchst kein Konto. Export und Import sind JSON-Dateien, die nur deinen lokalen Lernstand enthalten.</p></div></section>
    <div class="card"><div class="button-row"><button class="btn" data-action="export">Lernstand exportieren</button><button class="btn secondary" data-action="import">Lernstand importieren</button><button class="btn secondary" data-action="reset">Lernstand zurücksetzen</button><button class="btn ghost" data-action="print-summary">Druckübersicht</button><input id="import-file" class="sr-only" type="file" accept="application/json"></div>
    <p class="muted-copy">Keine Anmeldung, kein Analyse-Tracking. Das Löschen der Browserdaten kann deinen Lernstand entfernen – exportiere vorher eine Sicherung.</p></div>`;
}

function startPlacement() {
  state.view = 'placement';
  state.placement = { done: false, answers: {} };
  renderPlacement();
}

function renderPlacement() {
  const answered = Object.keys(state.placement.answers || {}).length;
  root.innerHTML = `${header('KURZER START-CHECK', 'Einstufungstest ohne Note', 'Der Test zeigt dir Themen, die du zuerst wiederholen könntest. Er bewertet nicht deine Leistung und verlinkt direkt zu den passenden Erklärungen.')}
    ${placementQuestions.map((item, index) => `<section class="exam-task"><div class="question-meta"><span class="tag">Frage ${index + 1}/${placementQuestions.length}</span><span class="tag">Modul ${item.module}</span></div><h3>${escapeHtml(item.question)}</h3><div class="choice-list">${item.choices.map((choice, i) => `<label class="choice"><input type="radio" name="${item.id}" data-placement="${item.id}" value="${i}" ${String(state.placement.answers[item.id]) === String(i) ? 'checked' : ''}> ${escapeHtml(choice)}</label>`).join('')}</div></section>`).join('')}
    <div class="button-row"><button class="btn" data-action="finish-placement">Ergebnis und Erklärungen ansehen (${answered}/${placementQuestions.length})</button><button class="btn secondary" data-action="open-start">Zurück zum Lernplan</button></div>
    ${state.placement.done ? renderPlacementResult() : ''}`;
}

function renderPlacementResult() {
  const weak = [...new Set(placementQuestions.filter((item) => state.placement.answers[item.id] !== item.answer).map((item) => item.module))];
  const correct = placementQuestions.filter((item) => state.placement.answers[item.id] === item.answer).length;
  const suggestions = (weak.length ? weak : modules.filter((item) => state.relevantModules.includes(item.id)).map((item) => item.id)).slice(0, 5);
  return `<div class="exam-result"><h2>${correct} von ${placementQuestions.length} Antworten richtig</h2><p>Das ist ein Lernhinweis, keine Note. ${weak.length ? 'Für diese Themen könntest du die Erklärungen ansehen:' : 'Gut gemacht. Wähle selbst, was für deine Arbeit relevant ist.'}</p><div class="button-row">${suggestions.map((id) => `<button class="btn secondary" data-open-module="${id}">Modul ${id} ansehen</button>`).join('')}</div></div>`;
}

function lessonLink(moduleId) {
  go('learn', { moduleId });
}

function setAnswerDraft() {
  const task = taskById(state.taskId);
  let value;
  if (task.type === 'multi') {
    value = [...document.querySelectorAll('input[name="task-answer"]:checked')].map((input) => Number(input.value));
  } else if (task.type === 'choice' || task.type === 'truefalse') {
    const input = document.querySelector('input[name="task-answer"]:checked');
    value = task.type === 'truefalse'
      ? { choice: input ? Number(input.value) : null, reason: document.querySelector('#reason-input')?.value || '' }
      : input ? Number(input.value) : null;
  } else {
    const input = document.querySelector('#answer-input');
    if (!input) return null;
    value = input.value;
  }
  state.answerDraft = { taskId: task.id, value };
  return value;
}

function gradeChoice(task, value) {
  const isMulti = task.type === 'multi';
  const isTrueFalse = task.type === 'truefalse';
  const selected = isMulti ? value : value?.choice ?? value;
  const hasSelection = task.type === 'numeric'
    ? parseLocaleNumber(value) !== null
    : isMulti ? Array.isArray(selected) && selected.length > 0 : Number.isInteger(selected);
  if (!hasSelection) {
    notify('Wähle zuerst eine Antwort aus.');
    return;
  }
  if (isTrueFalse && !String(value.reason || '').trim()) {
    notify('Begründe deine Entscheidung kurz, bevor du sie prüfst.');
    return;
  }
  if (task.type === 'numeric') {
    if (parseLocaleNumber(value) === null) {
      notify('Gib bitte eine Zahl ein. Dezimalkomma und Dezimalpunkt sind möglich.');
      return;
    }
  }
  state.lastCorrect = isAnswerCorrect(task.type, value, task.answer, 0.01);
  state.solutionShown = task.id;
  const attempt = state.attempts[task.id] || { attempts: 0, interval: 0 };
  attempt.attempts += 1;
  attempt.lastResponse = JSON.stringify(value);
  attempt.lastRating = state.lastCorrect ? 'correct' : 'wrong';
  attempt.correct = state.lastCorrect;
  const intervalSequence = [1, 3, 7];
  attempt.interval = state.lastCorrect ? intervalSequence[Math.min(attempt.interval, intervalSequence.length - 1)] : 0;
  attempt.due = state.lastCorrect ? makeReviewDate(today(), attempt.interval) : today();
  state.attempts[task.id] = attempt;
  saveState();
  renderPractice();
  if (state.lastCorrect) notify('Richtig. Vergleiche trotzdem kurz die Begründung.');
  else notify('Noch nicht ganz – lies die Erklärung und plane eine Wiederholung ein.');
}

function revealOpenAnswer() {
  const task = taskById(state.taskId);
  const value = setAnswerDraft();
  if (value === null || !String(value).trim()) {
    notify('Schreibe zuerst einen Antwortversuch. Offene Antworten werden nicht automatisch benotet.');
    return;
  }
  state.solutionShown = task.id;
  const attempt = state.attempts[task.id] || { attempts: 0, interval: 0 };
  attempt.attempts += 1;
  attempt.lastResponse = safeText(String(value), 5000);
  attempt.due = today();
  attempt.lastRating = 'pending';
  state.attempts[task.id] = attempt;
  saveState();
  renderPractice();
}

function rateTask(taskId, rating) {
  const task = taskById(taskId);
  const attempt = normalizeAttempt(state.attempts[task.id] || { attempts: 1, interval: 0 });
  const intervals = { correct: [1, 3, 7], unsure: [1, 1, 3], wrong: [0, 1, 1] };
  if (rating === 'correct') attempt.interval = intervals.correct[Math.min(attempt.interval, 2)];
  else if (rating === 'unsure') attempt.interval = intervals.unsure[Math.min(attempt.interval, 2)];
  else attempt.interval = intervals.wrong[Math.min(attempt.interval, 2)];
  attempt.lastRating = rating;
  attempt.correct = rating === 'correct';
  state.lastCorrect = rating === 'correct';
  attempt.due = rating === 'wrong' ? today() : makeReviewDate(today(), attempt.interval);
  state.attempts[task.id] = attempt;
  delete state.solutionShown;
  delete state.answerDraft;
  state.hintLevel = 0;
  saveState();
  renderPractice();
  notify(rating === 'correct' ? `Gut! Wiederholung in ${attempt.interval} Tag(en) vorgemerkt.` : 'Die Aufgabe bleibt als Wiederholung vorgemerkt.');
}

function showMapForModule(moduleId) {
  const map = mindmaps.find((item) => item.branches.some((branch) => branch.module === moduleId)) || mindmaps[0];
  state.mapId = map.id;
  go('maps');
}

function showEpisodeForModule(moduleId) {
  const episode = episodes.find((item) => item.module === moduleId) || episodes[0];
  state.podcast.id = episode.id;
  state.podcast.chapter = 0;
  episodeParagraph = 0;
  go('podcasts');
}

function startExam(id) {
  const exam = exams.find((item) => item.id === id);
  if (!exam) return;
  const duration = Number(document.querySelector('#exam-duration')?.value) || 60;
  state.exam = { id, duration, startedAt: Date.now(), answers: {}, finished: false };
  saveState();
  renderActiveExam();
}

function finishExam() {
  if (!state.exam || state.exam.finished) return;
  const exam = exams.find((item) => item.id === state.exam.id);
  if (!exam) return;
  document.querySelectorAll('[data-exam-answer]').forEach((input) => {
    state.exam.answers[input.dataset.examAnswer] = safeText(input.value, 5000);
  });
  state.exam.finished = true;
  state.exam.scores = Object.fromEntries(exam.ids.map((id) => [id, 0]));
  saveState();
  renderExamResult();
}

function beginSpeech() {
  const episode = episodes.find((item) => item.id === state.podcast.id) || episodes[0];
  if (!('speechSynthesis' in window)) {
    notify('Dein Browser unterstützt keine System-Sprachausgabe. Das vollständige Transkript bleibt verfügbar.');
    return;
  }
  const paragraphs = episode.text.split(/\n\n+/);
  const start = Math.max(0, Math.min(Number(state.podcast.chapter) || 0, paragraphs.length - 1));
  episodeParagraph = start;
  utteranceQueue = paragraphs.slice(start);
  speechActive = true;
  speakNextParagraph(episode, paragraphs.length);
  renderPodcasts();
}

function speakNextParagraph(episode, total) {
  if (!speechActive || utteranceQueue.length === 0) {
    speechActive = false;
    state.podcast.chapter = Math.min(episodeParagraph, total - 1);
    if (episodeParagraph >= total) {
      if (!state.podcast.completed.includes(episode.id)) state.podcast.completed.push(episode.id);
      state.podcast.chapter = 0;
    }
    saveState();
    renderPodcasts();
    return;
  }
  const text = utteranceQueue.shift();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'de-DE';
  utterance.rate = Math.max(.5, Math.min(2, Number(state.podcast.speed) || 1));
  const voice = voices.find((item) => item.name === state.podcast.voice);
  if (voice) utterance.voice = voice;
  currentUtterance = utterance;
  utterance.onend = () => {
    episodeParagraph += 1;
    state.podcast.chapter = Math.min(episodeParagraph, total - 1);
    saveState();
    renderPodcasts();
    speakNextParagraph(episode, total);
  };
  utterance.onerror = (event) => {
    speechActive = false;
    console.error('System-Sprachausgabe fehlgeschlagen.', event.error);
    notify('Die Systemstimme konnte den Text nicht vorlesen. Prüfe die Browser- oder Geräteeinstellungen.');
    renderPodcasts();
  };
  window.speechSynthesis.speak(utterance);
}

function stopSpeech(cancel = true) {
  speechActive = false;
  utteranceQueue = [];
  currentUtterance = null;
  if (cancel && 'speechSynthesis' in window) window.speechSynthesis.cancel();
}

function exportProgress() {
  const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), state }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `vwl-lernstand-${today()}.json`;
  link.click();
  URL.revokeObjectURL(url);
  notify('Dein Lernstand wurde exportiert.');
}

function importProgress(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const payload = JSON.parse(String(reader.result));
      const incoming = payload?.state;
      if (payload?.version !== 1 || !incoming || typeof incoming !== 'object' || !incoming.attempts || typeof incoming.attempts !== 'object') {
        throw new Error('Das Dateiformat oder die Version ist nicht gültig.');
      }
      const clean = defaultState();
      clean.attempts = Object.fromEntries(Object.entries(incoming.attempts).filter(([id, value]) => tasks.some((task) => task.id === id) && value && typeof value === 'object').map(([id, value]) => [id, {
        attempts: Math.max(0, Number(value.attempts) || 0), interval: Math.max(0, Number(value.interval) || 0),
        due: /^\d{4}-\d{2}-\d{2}$/.test(value.due) ? value.due : today(),
        lastRating: ['correct', 'unsure', 'wrong', 'pending'].includes(value.lastRating) ? value.lastRating : 'pending',
        lastResponse: safeText(value.lastResponse, 5000)
      }]));
      clean.favorites = Array.isArray(incoming.favorites) ? incoming.favorites.filter((id) => tasks.some((task) => task.id === id)) : [];
      clean.relevantModules = Array.isArray(incoming.relevantModules) ? incoming.relevantModules.filter((id) => modules.some((item) => item.id === id)) : clean.relevantModules;
      clean.settings = { ...clean.settings, ...(incoming.settings || {}) };
      clean.settings.theme = clean.settings.theme === 'dark' ? 'dark' : 'light';
      state = clean;
      saveState();
      go('progress');
      notify('Lernstand erfolgreich importiert.');
    } catch (error) {
      console.error('Import der Lernstanddatei fehlgeschlagen.', error);
      notify(`Import nicht möglich: ${error.message}`);
    }
  };
  reader.onerror = () => notify('Die ausgewählte Datei konnte nicht gelesen werden.');
  reader.readAsText(file);
}

function resetProgress() {
  const confirmed = window.confirm('Möchtest du deinen gesamten lokal gespeicherten Lernstand wirklich zurücksetzen? Diese Aktion kann nicht rückgängig gemacht werden.');
  if (!confirmed) return;
  state = defaultState();
  saveState();
  go('start');
  notify('Der Lernstand wurde zurückgesetzt.');
}

function printSummary() {
  const printable = window.open('', '_blank', 'noopener,noreferrer');
  if (!printable) {
    window.print();
    return;
  }
  const content = modules.filter((item) => state.relevantModules.includes(item.id)).map((item) => `<h2>Modul ${item.id}: ${escapeHtml(item.title)}</h2><p><strong>Lernziel:</strong> ${escapeHtml(item.goal)}</p><p>${escapeHtml(item.summary)}</p><p><strong>Formeln:</strong> ${item.formula.map(escapeHtml).join(' · ')}</p><p><strong>Beispiel:</strong> ${escapeHtml(item.example)}</p>`).join('');
  printable.document.write(`<!doctype html><html lang="de"><head><meta charset="utf-8"><title>VWL – Lernübersicht</title><style>body{font:14px/1.6 system-ui,sans-serif;max-width:800px;margin:2rem auto;color:#17231f}h1{font-size:28px}h2{margin-top:2rem;border-bottom:1px solid #ccc;padding-bottom:.4rem}p{margin:.5rem 0}@media print{body{margin:0}}</style></head><body><h1>VWL verstehen – Das muss ich können</h1><p>Fachliche Kurzfassung deiner ausgewählten prüfungsrelevanten Themen.</p>${content}</body></html>`);
  printable.document.close();
  printable.focus();
  setTimeout(() => printable.print(), 300);
}

function review30() {
  state.review30Until = Date.now() + 30 * 60 * 1000;
  state.practiceDueOnly = false;
  const weak = tasks.find((task) => {
    const record = state.attempts[task.id];
    return record && ['wrong', 'unsure'].includes(record.lastRating);
  });
  const next = dueTasks()[0] || weak || tasks.find((task) => state.relevantModules.includes(task.module)) || tasks[0];
  go('practice', { taskId: next.id });
}

document.addEventListener('click', (event) => {
  const target = event.target.closest('button,[data-open-module],[data-open-task]');
  if (!target) return;
  if (target.matches('[data-view]')) {
    if (target.dataset.view === 'practice') state.practiceDueOnly = false;
    go(target.dataset.view);
  } else if (target.dataset.openModule) lessonLink(target.dataset.openModule);
  else if (target.dataset.openTask) {
    state.solutionShown = null;
    go('practice', { taskId: target.dataset.openTask });
  } else if (target.dataset.tier) {
    state.tier = target.dataset.tier;
    saveState();
    renderLearn();
  } else if (target.dataset.map) {
    state.mapId = target.dataset.map;
    renderMaps();
  } else if (target.dataset.openMap) showMapForModule(target.dataset.openMap);
  else if (target.dataset.openEpisode) showEpisodeForModule(target.dataset.openEpisode);
  else if (target.dataset.episode) {
    stopSpeech();
    state.podcast.id = target.dataset.episode;
    state.podcast.chapter = 0;
    episodeParagraph = 0;
    saveState();
    renderPodcasts();
  } else if (target.dataset.openStart !== undefined) go('start');
  else if (target.dataset.startExam) {
    const exam = exams.find((item) => item.id === target.dataset.startExam);
    root.innerHTML = `${header(exam.level.toUpperCase(), exam.title, 'Lege deine Bearbeitungszeit fest. Der Standardwert beträgt 60 Minuten.')}
      <div class="card" style="max-width:480px;margin-top:20px"><label for="exam-duration">Bearbeitungszeit in Minuten</label><input id="exam-duration" type="number" min="10" max="180" step="5" value="60"><div class="button-row"><button class="btn" data-confirm-exam="${exam.id}">Prüfung beginnen</button><button class="btn secondary" data-view="exam">Zurück</button></div></div>`;
  } else if (target.dataset.confirmExam) startExam(target.dataset.confirmExam);
  else if (target.dataset.action) handleAction(target.dataset.action, target);
});

function handleAction(action, target) {
  if (action === 'placement') startPlacement();
  else if (action === 'open-start') go('start');
  else if (action === 'open-exam') go('exam');
  else if (action === 'open-podcast') go('podcasts');
  else if (action === 'practice-due') {
    const next = dueTasks()[0];
    if (!next) {
      state.practiceDueOnly = false;
      go('practice');
      notify('Noch keine Wiederholungen fällig. Du kannst alle Aufgaben üben.');
    } else {
      state.practiceDueOnly = true;
      go('practice', { taskId: next.id });
    }
  } else if (action === 'practice-all') {
    state.practiceDueOnly = false;
    renderPractice();
  } else if (action === 'next-task') {
    const source = state.practiceDueOnly && dueTasks().length ? dueTasks() : tasks;
    const index = source.findIndex((task) => task.id === state.taskId);
    const next = source[(index + 1) % source.length] || tasks[0];
    state.solutionShown = null;
    state.answerDraft = null;
    state.hintLevel = 0;
    go('practice', { taskId: next.id });
  } else if (action === 'hint') {
    state.hintLevel = Math.min(2, state.hintLevel + 1);
    renderPractice();
  } else if (action === 'check-answer') {
    const task = taskById(state.taskId);
    const value = setAnswerDraft();
    if (['choice', 'truefalse', 'multi', 'numeric'].includes(task.type)) gradeChoice(task, value);
    else revealOpenAnswer();
  } else if (action === 'assessment') {
    const checked = [...document.querySelectorAll('.self-criterion:checked')].length;
    rateTask(target.dataset.task, checked === 3 ? 'correct' : checked > 0 ? 'unsure' : 'wrong');
  } else if (action === 'rate-correct') rateTask(target.dataset.task, 'correct');
  else if (action === 'rate-unsure') rateTask(target.dataset.task, 'unsure');
  else if (action === 'rate-wrong') rateTask(target.dataset.task, 'wrong');
  else if (action === 'favorite') {
    const id = target.dataset.task;
    state.favorites = state.favorites.includes(id) ? state.favorites.filter((value) => value !== id) : [...state.favorites, id];
    saveState();
    renderPractice();
  } else if (action === 'finish-placement') {
    state.placement.done = true;
    state.relevantModules = [...new Set([...state.relevantModules, ...placementQuestions.filter((item) => state.placement.answers[item.id] !== item.answer).map((item) => item.module)])];
    saveState();
    renderPlacement();
  } else if (action === 'play-audio') beginSpeech();
  else if (action === 'pause-audio') {
    stopSpeech();
    renderPodcasts();
  } else if (action === 'prev-chapter' || action === 'next-chapter') {
    stopSpeech();
    const episode = episodes.find((item) => item.id === state.podcast.id) || episodes[0];
    const max = episode.text.split(/\n\n+/).length - 1;
    state.podcast.chapter = Math.max(0, Math.min(max, Number(state.podcast.chapter) + (action === 'next-chapter' ? 1 : -1)));
    episodeParagraph = state.podcast.chapter;
    saveState();
    renderPodcasts();
  } else if (action === 'mark-episode') {
    if (!state.podcast.completed.includes(state.podcast.id)) state.podcast.completed.push(state.podcast.id);
    saveState();
    renderPodcasts();
    notify('Folge im Lernfortschritt markiert.');
  } else if (action === 'finish-exam') finishExam();
  else if (action === 'new-exam') {
    state.exam = null;
    go('exam');
  } else if (action === 'score') {
    state.exam.scores[target.dataset.scoreTask] = Number(target.dataset.score);
    saveState();
    renderExamResult();
  } else if (action === 'export') exportProgress();
  else if (action === 'import') document.querySelector('#import-file')?.click();
  else if (action === 'reset') resetProgress();
  else if (action === 'print-summary') printSummary();
  else if (action === 'review-30') review30();
  else if (action === 'stop-review') {
    delete state.review30Until;
    clearInterval(reviewClock);
    saveState();
    renderPractice();
  }
}

document.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'exam-date') {
    state.settings.examDate = target.value;
    saveState();
    renderStart();
  } else if (target.id === 'minutes-per-day') {
    state.settings.minutesPerDay = Math.max(10, Math.min(300, Number(target.value) || 30));
    saveState();
  } else if (target.matches('[data-relevant]')) {
    const id = target.dataset.relevant;
    state.relevantModules = target.checked ? [...new Set([...state.relevantModules, id])] : state.relevantModules.filter((value) => value !== id);
    saveState();
  } else if (target.id === 'answer-input') {
    state.answerDraft = { taskId: state.taskId, value: target.value };
  } else if (target.id === 'reason-input') {
    const choice = document.querySelector('input[name="task-answer"]:checked');
    state.answerDraft = { taskId: state.taskId, value: { choice: choice ? Number(choice.value) : null, reason: target.value } };
  } else if (target.matches('[data-exam-answer]')) {
    state.exam.answers[target.dataset.examAnswer] = safeText(target.value, 5000);
    saveState();
  } else if (target.id === 'chart-slider') {
    state.chart.value = target.value;
    updateChart();
  }
});

document.addEventListener('change', (event) => {
  const target = event.target;
  if (target.id === 'task-select' && target.value) {
    state.solutionShown = null;
    state.answerDraft = null;
    go('practice', { taskId: target.value });
  } else if (target.matches('[data-placement]')) {
    state.placement.answers[target.dataset.placement] = Number(target.value);
    saveState();
  } else if (target.matches('[data-must-know]')) {
    state.mustKnow ||= {};
    state.mustKnow[target.dataset.mustKnow] = target.checked;
    saveState();
  } else if (target.id === 'glossary-search') {
    state.referenceSearch = target.value;
    renderReference();
    const input = document.querySelector('#glossary-search');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  } else if (target.id === 'chart-mode') {
    state.chart.mode = target.value;
    updateChart();
  } else if (target.id === 'chapter-select') {
    stopSpeech();
    state.podcast.chapter = Number(target.value);
    episodeParagraph = state.podcast.chapter;
    saveState();
    renderPodcasts();
  } else if (target.id === 'speed-select') {
    state.podcast.speed = Number(target.value);
    saveState();
  } else if (target.id === 'voice-select') {
    state.podcast.voice = target.value;
    saveState();
  } else if (target.id === 'import-file') importProgress(target.files?.[0]);
});

function updateChart() {
  const mode = document.querySelector('#chart-mode')?.value || state.chart.mode || 'demand';
  const value = Number(document.querySelector('#chart-slider')?.value || state.chart.value || 5);
  state.chart = { mode, value };
  const chart = document.querySelector('#chart-svg');
  if (chart) chart.innerHTML = drawChart(mode, value);
  const output = document.querySelector('#chart-output');
  if (output) output.value = String(value);
  const explanation = document.querySelector('#chart-explanation');
  if (explanation) explanation.textContent = chartExplanation(mode, value);
  saveState();
}

document.addEventListener('keydown', (event) => {
  const row = event.target.closest('[data-open-module]');
  if (row && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    lessonLink(row.dataset.openModule);
  }
});

document.querySelector('#menu-toggle').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
document.querySelector('#theme-toggle').addEventListener('click', () => {
  state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
  saveState();
  render();
});
document.querySelector('#quick-search').addEventListener('click', () => {
  state.referenceSearch = '';
  go('reference');
  setTimeout(() => document.querySelector('#glossary-search')?.focus(), 0);
});

function loadVoices() {
  if (!('speechSynthesis' in window)) return;
  voices = window.speechSynthesis.getVoices();
  if (state.view === 'podcasts') renderPodcasts();
}
if ('speechSynthesis' in window) {
  loadVoices();
  window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
}

state.lastActive = today();
saveState();
if (state.view === 'placement') renderPlacement();
else if (state.view === 'learn') renderLearn();
else render();
