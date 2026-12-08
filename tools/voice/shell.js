/*
 * The app shell shared by every Voice Studio page: the sidebar with navigation
 * and the engine status card. A page includes
 *   <aside class="sidebar" id="sidebar" data-page="voices"></aside>
 * and calls Shell.status({...}) whenever it learns something new.
 */
(() => {
  const ICONS = {
    mark: '<path d="M8 1.5a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0V4A2.5 2.5 0 0 0 8 1.5Z"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5"/>',
    voices: '<path d="M2 8h1.5M5 5v6M8 2.5v11M11 5v6M14 8h-1.5"/>',
    speak: '<path d="M2.5 6v4h2.5l3.5 3V3L5 6H2.5Z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.5a6 6 0 0 1 0 9"/>',
    podcasts: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M5 6.5h6M5 9.5h3.5"/>',
    report: '<path d="M3 13.5V2.5h7l3 3v8H3Z"/><path d="M6 8.5h4M6 11h4"/>',
  };
  const icon = (name, size = 16) =>
    `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

  const NAV = [
    { id: "voices", label: "Voices", href: "/#record", icon: "voices" },
    { id: "speak", label: "Speak", href: "/#try", icon: "speak" },
    { id: "podcasts", label: "Podcasts", href: "/podcast", icon: "podcasts" },
  ];

  function mount() {
    const side = document.getElementById("sidebar");
    if (!side) return;
    side.innerHTML = `
      <div class="brand"><span class="brand-mark">${icon("mark", 15)}</span>EchoAgent</div>
      <div class="nav-label">Workspace</div>
      ${NAV.map(item => `<a class="nav" data-nav="${item.id}" href="${item.href}">${icon(item.icon)}<span>${item.label}</span><span class="count" data-count="${item.id}"></span></a>`).join("")}
      <div class="side-foot">
        <div class="status-card">
          <div class="status-row"><span class="dot" id="shell-engine-dot"></span><b id="shell-engine">Checking engine…</b></div>
          <div id="shell-engine-detail"></div>
          <div class="status-row hidden" id="shell-groq-row" style="margin-top:6px"><span class="dot" id="shell-groq-dot"></span><span id="shell-groq"></span></div>
        </div>
        <div class="status-card"><span class="dim">Default voice</span><br><b id="shell-narrator">none</b></div>
      </div>`;
    setActive(side.dataset.page);
  }

  function setActive(id) {
    for (const link of document.querySelectorAll("[data-nav]")) link.classList.toggle("on", link.dataset.nav === id);
  }

  function text(id, value) { const el = document.getElementById(id); if (el && el.textContent !== value) el.textContent = value; }
  function dot(id, kind) { const el = document.getElementById(id); if (el) el.className = "dot " + (kind || ""); }

  /** engine: {ready, checking, detail, gpu}; narrator: string|null; groq: boolean|undefined; counts: {podcasts, voices} */
  function status({ engine, narrator, groq, counts } = {}) {
    if (engine) {
      dot("shell-engine-dot", engine.checking ? "busy" : engine.ready ? "ok" : "bad");
      text("shell-engine", engine.checking ? "Checking engine…" : engine.ready ? "Engine ready" : "Engine not installed");
      text("shell-engine-detail", engine.checking ? "" : engine.ready ? (engine.gpu || "CPU only") : "Run npm run voice:setup");
    }
    if (narrator !== undefined) text("shell-narrator", narrator || "none");
    if (groq !== undefined) {
      document.getElementById("shell-groq-row")?.classList.remove("hidden");
      dot("shell-groq-dot", groq ? "ok" : "warn");
      text("shell-groq", groq ? "Script writer ready" : "Add a Groq key on Podcasts");
    }
    for (const [key, value] of Object.entries(counts || {})) {
      for (const el of document.querySelectorAll(`[data-count="${key}"]`)) el.textContent = value ? String(value) : "";
    }
  }

  window.Shell = { icon, status, setActive };
  mount();
})();
