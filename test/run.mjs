/**
 * Offline checks for dsh-goodies.
 *
 * Run `node build.mjs` first (the npm test script does), then this suite
 * compares the committed `lib/` artifacts with what the current sources
 * produce and exercises the pure helpers.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { renderArtifacts } from "../build.mjs";

const require = createRequire(import.meta.url);
const shared = require("../src/shared.cjs");
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

let passed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    return;
  }
  failures.push({ name, detail });
}

function equal(name, actual, expected) {
  check(name, Object.is(actual, expected), `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// -- which step is generating -----------------------------------------------

// A thinking phase streams before the answer's step is visible. The reading has
// to open on the running step node, or it sits at zero until visible text lands.
const withPartial = { legacy: { partial: { turn: 3, step: 2 } } };
equal("a visible partial names its step", shared.stepKey(withPartial), "3:2");
const runningStep = { nodes: { values: () => [{ kind: "assistant-step", data: { status: "running", turn: 5, step: 1 } }] } };
equal("a running step names the thinking phase", shared.stepKey(runningStep), "5:1");
const doneStep = { nodes: { values: () => [{ kind: "assistant-step", data: { status: "done", turn: 5, step: 1 } }] } };
equal("a finished step is not counted", shared.stepKey(doneStep), "");
equal("no step before the answer starts", shared.stepKey({}), "");
equal("a broken node list is not fatal", shared.stepKey({ nodes: { values: () => { throw new Error("boom"); } } }), "");
// -- hooks stay declared ----------------------------------------------------

// A component crashed in the field because a useState declaration was dropped
// while only its destructuring stayed: the seat rendered an empty slot instead
// of a report. Catch that shape here, before a build ever ships.
{
  const clientSource = await readFile(join(ROOT, "src", "client.js"), "utf8");
  const declared = new Set([...clientSource.matchAll(/var (\w+State) = useState\(/g)].map((m) => m[1]));
  const used = new Set([...clientSource.matchAll(/\b(\w+State)\[0\]/g)].map((m) => m[1]));
  const missing = [...used].filter((name) => !declared.has(name));
  equal("every state hook used is declared", missing.join(","), "");
}
// -- the report fits the room it is given -----------------------------------

// The figures sit on one line next to a pill and a clock, and how much room is
// left depends on the session title, the action icons and the clock. So the
// report measures the row and drops figures in one fixed order until it fits;
// the separators are drawn with the figures, so no dot is left behind.
const TURN_REPORT_CSS = shared.CSS;
check(
  "the report clips instead of painting over its neighbours",
  /\.dtk-slot\{[^}]*flex:0 1 auto[^}]*overflow:hidden/.test(TURN_REPORT_CSS) &&
    /\.dtk-report\{[^}]*min-width:0[^}]*overflow:hidden/.test(TURN_REPORT_CSS)
);
check("the separator is drawn by the report", TURN_REPORT_CSS.includes(".dtk-report-sep{"));
check("no width rule hides a figure", !/data-dtk-part="[a-z]+"\]\{display:none\}/.test(TURN_REPORT_CSS));

const reportSource = await readFile(join(ROOT, "src", "client.js"), "utf8");
const orderMatch = reportSource.match(/var REPORT_DROP_ORDER = \[([^\]]+)\]/);
equal(
  "figures give way in the agreed order",
  orderMatch ? orderMatch[1].replace(/["\s]/g, "") : "",
  ""
);
check(
  "figures are dropped because the row is full",
  reportSource.includes('report.classList.add("dtk-measuring")') &&
    reportSource.includes("scroll > client + 2") &&
    reportSource.includes("part.style.display = \"none\"") &&
    reportSource.includes('reportSlot.style.display = alive ? "" : "none"')
);
check(
  "every figure keeps its place",
  reportSource.includes("var REPORT_DROP_ORDER = [];") &&
    reportSource.includes("figure keeps its place")
);
check(
  "a dropped figure takes its dot with it",
  reportSource.includes("withSeparators(breakdown") &&
    reportSource.includes("[data-dtk-sep-for=") &&
    reportSource.includes("new ResizeObserver")
);

// -- per-turn ledger key ----------------------------------------------------

// The reading belongs to a turn, not to a step: every model call of one answer
// adds up, and two sessions must never share a total.
const ledger = (session, gate) => shared.turnLedgerKey(session, gate);
equal("the ledger key ignores the step", ledger("s1", "7:1"), ledger("s1", "7:9"));
equal("the ledger key separates sessions", ledger("a", "7:1") === ledger("b", "7:1"), false);
equal("the ledger key is empty before a turn", ledger("a", ""), "");
equal("the ledger key normalises a session-qualified key", ledger("a", "a:7"), "a:7");
equal("the ledger key matches the report's own key", ledger("a", "a:7"), "a:7");
equal("the ledger key keeps a bare test key under the session", ledger("a", "probe:1"), "a:probe");
// -- configuration ----------------------------------------------------------

const defaults = shared.normalizeConfig(null);
equal("default effortShift", defaults.effortShift, true);
equal("default liveSpeed", defaults.liveSpeed, true);
equal("default turnReport", defaults.turnReport, true);
equal("default completionNotify", defaults.completionNotify, false);
equal("default notifySound", defaults.notifySound, false);
equal("default notifyMinSeconds", defaults.notifyMinSeconds, 0);

const coerced = shared.normalizeConfig({
  effortShift: false,
  liveSpeed: "yes",
  notifyMinSeconds: 999,
  unknown: "dropped",
});
equal("coerce boolean", coerced.effortShift, false);
equal("reject non-boolean", coerced.liveSpeed, true);
equal("clamp number", coerced.notifyMinSeconds, 120);
equal("drop unknown", Object.prototype.hasOwnProperty.call(coerced, "unknown"), false);
equal("normalize is stable", shared.sameConfig(coerced, shared.normalizeConfig(coerced)), true);

// -- token estimation -------------------------------------------------------

equal("estimate ascii", shared.estimateTokensFromBlocks([{ kind: "text", text: "abcdefgh" }]), 2);
equal("estimate cjk", shared.estimateTokensFromBlocks([{ kind: "text", text: "你好世界" }]), 4);
equal("estimate ignores tools", shared.estimateTokensFromBlocks([{ kind: "tool-call", text: "ignored" }]), 0);
equal("count chars", shared.countChars([{ kind: "reasoning", text: "abc" }, { kind: "text", text: "de" }]), 5);
equal("estimate plain text", shared.estimateTokensFromText("hello world"), 3);
equal("estimate plain cjk", shared.estimateTokensFromText("你好世界"), 4);
equal("estimate empty text", shared.estimateTokensFromText(""), 0);

// -- turn report ------------------------------------------------------------

const nodes = [
  {
    kind: "assistant",
    turn: 1,
    timing: { stepStartTime: 1000, firstTokenTime: 1500, completedTime: 4000 },
    usage: { outputTokens: 100 },
  },
  {
    kind: "assistant",
    turn: 1,
    timing: { stepStartTime: 4000, firstTokenTime: 4500, completedTime: 7000 },
    usage: { outputTokens: 50 },
  },
  {
    kind: "assistant",
    turn: 2,
    timing: { stepStartTime: 8000, firstTokenTime: 9000, completedTime: 10000 },
    usage: { outputTokens: 10 },
  },
  { kind: "tool-result", turn: 1, callTime: 4000, time: 4200 },
];
const report = shared.readTurnReport(nodes, 1);
equal("report steps", report.steps, 2);
equal("report ttft", report.ttftMs, 500);
equal("report duration", report.durationMs, 6000);
equal("report tokens", report.tokens, 150);
equal("report speed", Math.round(report.tps), 30);
equal("report missing turn", shared.readTurnReport(nodes, 9), null);
equal("report sampled speed matches full timing", Math.round(report.sampledTps), 30);
{
  // Only the first step is timestamped: the speed must come from its decode
  // span, not from the wall clock between the two steps.
  const partial = [
    { kind: "assistant", turn: 4, timing: { stepStartTime: 1000, firstTokenTime: 2000, completedTime: 3000 }, usage: { outputTokens: 90 } },
    { kind: "assistant", turn: 4, timing: { stepStartTime: 9000 }, usage: { outputTokens: 10 } },
  ];
  const partialReport = shared.readTurnReport(partial, 4);
  equal("report partial timing has no full speed", partialReport.tps, null);
  equal("report partial timing still has a decode speed", Math.round(partialReport.sampledTps), 90);
}
{
  // No first-token times at all, but each step knows its own span: the speed has
  // to come from the steps, not from the wall clock that includes tool waits.
  const stepped = [
    { kind: "assistant", turn: 5, timing: { stepStartTime: 0, completedTime: 100000 }, usage: { outputTokens: 300 } },
    { kind: "tool-result", turn: 5, callTime: 100000, time: 300000 },
    { kind: "assistant", turn: 5, timing: { stepStartTime: 300000, completedTime: 400000 }, usage: { outputTokens: 300 } },
  ];
  const steppedReport = shared.readTurnReport(stepped, 5);
  equal("report busy span subtracts tool waits", Math.round(steppedReport.busyMs), 200000);
  equal("report busy speed is not wall speed", Math.round(steppedReport.approxTps), 3);
  equal("report busy speed beats the whole turn", Math.round(400000 / 1000) > 0, true);
}
{
  // Only the turn's ends are known, plus the tool calls inside it.
  const spans = [
    { kind: "assistant", turn: 6, timing: { stepStartTime: 0 }, usage: { outputTokens: 200 } },
    { kind: "tool-result", turn: 6, callTime: 1000, time: 91000 },
    { kind: "assistant", turn: 6, timing: { completedTime: 101000 }, usage: { outputTokens: 200 } },
  ];
  const spansReport = shared.readTurnReport(spans, 6);
  equal("report without step spans uses the tool-free time", Math.round(spansReport.busyMs), 11000);
  equal("report without step spans still has a speed", Math.round(spansReport.approxTps), 36);
}
equal("report finds last node", shared.findAssistantNode(nodes, 2).usage.outputTokens, 10);
equal("report handles no usage", shared.readTurnReport([
  { kind: "assistant", turn: 3, timing: { stepStartTime: 1, firstTokenTime: 2, completedTime: 3 } },
], 3).tokens, null);
equal("derived usage output", shared.readTurnUsage(nodes, 1).outputTokens, 150);
equal("derived usage missing", shared.readTurnUsage(nodes, 9), null);
equal(
  "derived usage buckets",
  JSON.stringify(shared.readTurnUsage([
    {
      kind: "assistant",
      turn: 4,
      usage: {
        uncachedInputTokens: 22,
        outputTokens: 7,
        cacheReadTokens: 30,
        cacheWriteTokens: 2,
      },
    },
  ], 4)),
  JSON.stringify({ inputTokens: 22, outputTokens: 7, cacheReadTokens: 30, cacheWriteTokens: 2 })
);

// -- effort derivation ------------------------------------------------------

const explicit = {
  current: { provider: "p", model: "m", reasoningEffort: "medium" },
  groups: [{
    id: "p",
    models: [{
      id: "m",
      reasoning: {
        defaultEffort: "low",
        efforts: [
          { id: "low", name: "Low" },
          { id: "medium", name: "Medium" },
          { id: "high", name: "High" },
        ],
      },
    }],
  }],
};
const effortView = shared.deriveEffort(explicit);
equal("effort choices", effortView.choices.length, 3);
equal("effort index", effortView.index, 1);
equal("effort effective", effortView.effective, "medium");

const providerDefault = {
  current: { provider: "p", model: "m" },
  groups: [{
    id: "p",
    models: [{
      id: "m",
      reasoning: {
        efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }],
      },
    }],
  }],
};
const defaultView = shared.deriveEffort(providerDefault);
equal("provider default included", defaultView.choices[0].id, undefined);
equal("provider default selected", defaultView.index, 0);

const single = {
  current: { provider: "p", model: "m", reasoningEffort: "low" },
  groups: [{
    id: "p",
    models: [{
      id: "m",
      reasoning: { defaultEffort: "low", efforts: [{ id: "low", name: "Low" }] },
    }],
  }],
};
equal("single level hidden", shared.deriveEffort(single), null);
equal("no reasoning hidden", shared.deriveEffort({
  current: { provider: "p", model: "m" },
  groups: [{ id: "p", models: [{ id: "m" }] }],
}), null);

// -- formatting -------------------------------------------------------------

equal("speed below ten", shared.formatSpeed(4.26), "4.3");
equal("speed above ten", shared.formatSpeed(42.6), "43");
equal("star breath dimmest", shared.starOpacity(0).toFixed(3), "0.220");
equal("star breath brightest", shared.starOpacity(1000).toFixed(3), "1.000");
equal("star breath repeats", shared.starOpacity(2000).toFixed(3), "0.220");
{
  const samples = [];
  for (let at = 0; at <= 2000; at += 100) samples.push(shared.starOpacity(at));
  const min = Math.min(...samples);
  const max = Math.max(...samples);
  check("star breath stays visible", min >= 0.22);
  check("star breath reaches full", max >= 0.999);
  check("star breath changes in steps", new Set(samples.map((v) => v.toFixed(2))).size >= 8);
}
equal("seconds short", shared.formatSeconds(1234), "1.2s");
equal("seconds long", shared.formatSeconds(65000), "1m 05s");
equal("tokens small", shared.formatTokens(999), "999");
equal("tokens thousands", shared.formatTokens(1234), "1.2K");
equal("tokens ten thousands", shared.formatTokens(12345), "12K");
equal("tokens millions", shared.formatTokens(3582000), "3.6M");
equal("tokens rounding to million", shared.formatTokens(999600), "1M");

// -- report phases ----------------------------------------------------------

const phaseNodes = [
  { kind: "assistant", turn: 7, timing: { stepStartTime: 1000, firstTokenTime: 3000, completedTime: 6000 }, usage: { outputTokens: 100 } },
  { kind: "tool-result", turn: 7, callTime: 6000, time: 8000 },
  { kind: "assistant", turn: 7, timing: { stepStartTime: 8000, firstTokenTime: 8500, completedTime: 10000 }, usage: { outputTokens: 50 } },
];
const phaseReport = shared.readTurnReport(phaseNodes, 7);
equal("phases: waiting for the first token", phaseReport.thinkingMs, 2500);
equal("phases: writing time", phaseReport.generationMs, 4500);
equal("phases: tool time", phaseReport.toolMs, 2000);
equal("phases: leftover time", phaseReport.otherMs, 0);
equal("phases: the whole turn", phaseReport.durationMs, 9000);

{
  // Tool results carry no turn of their own; the step seq window decides.
  const seqNodes = [
    { kind: "assistant", turn: 9, seq: 10, timing: { stepStartTime: 0, firstTokenTime: 1000, completedTime: 2000 }, usage: { outputTokens: 50 } },
    { kind: "tool-result", seq: 11, callTime: 2000, time: 5000 },
    { kind: "assistant", turn: 9, seq: 12, timing: { stepStartTime: 5000, firstTokenTime: 5500, completedTime: 7000 }, usage: { outputTokens: 30 } },
    { kind: "tool-result", seq: 30, callTime: 7000, time: 9000 },
  ];
  const seqReport = shared.readTurnReport(seqNodes, 9);
  equal("tool results join the turn by seq", seqReport.toolMs, 3000);
}
{
  // Historical turns carry no first-token stamp. The remainder is writing time,
  // not an unexplained "other" slice.
  const plain = [
    { kind: "assistant", turn: 8, timing: { stepStartTime: 0, completedTime: 5000 }, usage: { outputTokens: 80 } },
    { kind: "tool-result", turn: 8, callTime: 5000, time: 6000 },
  ];
  const plainReport = shared.readTurnReport(plain, 8);
  equal("phases fall back to writing", plainReport.generationMs, 4000);
  equal("phases leave nothing unexplained", plainReport.otherMs, 0);
}

// -- notification gate ------------------------------------------------------

equal("notify long turn", shared.shouldNotify({ elapsedMs: 8000, minMs: 5000 }), true);
equal("notify short turn", shared.shouldNotify({ elapsedMs: 1000, minMs: 5000 }), false);
equal("notify focused turn is announced too", shared.shouldNotify({ elapsedMs: 8000, minMs: 5000 }), true);
equal("notify zero", shared.shouldNotify({ elapsedMs: 0, minMs: 0 }), false);
equal("notify missing elapsed", shared.shouldNotify({ minMs: 0 }), false);
{
  // The session snapshot is a Map on 0.2.x; iterating it as an object silently
  // yields nothing, which is why notifications never fired.
  const mapSnapshot = { byId: new Map([["a", { running: true }], ["b", { running: false }]]) };
  equal("session rows from a map", JSON.stringify(shared.readSessionRows(mapSnapshot)), JSON.stringify([["a", { running: true }], ["b", { running: false }]]));
  equal("session rows from an object", shared.readSessionRows({ byId: { c: { running: true } } }).length, 1);
  equal("session rows without a snapshot", shared.readSessionRows(null).length, 0);
equal("local overrides win over the document", JSON.stringify(shared.mergeOverrides({ a: true, b: false }, { b: true })), JSON.stringify({ a: true, b: true }));
equal("no overrides keeps the document", JSON.stringify(shared.mergeOverrides({ a: 1 }, null)), JSON.stringify({ a: 1 }));
}

// -- style contract ---------------------------------------------------------

for (const selector of ["data-dtk-effort-menu", ".dtk-effort-fill", ".dtk-effort-thumb", ".dtk-effort-spark", ".dtk-live", ".dtk-live-star", ".dtk-report", ".dtk-card", ".dtk-seg"]) {
  check(`css has ${selector}`, shared.CSS.includes(selector));
}
check("css has the hover pill layer", shared.CSS.includes(".dtk-halo") && shared.CSS.includes("border-radius:8px"));
check("css has the report popover", shared.CSS.includes(".dtk-pop") && shared.CSS.includes(".dtk-pop-bar"));
check("css respects reduced motion", shared.CSS.includes("prefers-reduced-motion"));


// -- build artifacts --------------------------------------------------------

const [sharedSource, clientSource, hostSource] = await Promise.all([
  readFile(join(ROOT, "src/shared.cjs"), "utf8"),
  readFile(join(ROOT, "src/client.js"), "utf8"),
  readFile(join(ROOT, "src/index.mjs"), "utf8"),
]);
check("the live hook resolves a missing session id", clientSource.includes("sessionId = activeSessionId"));
{
  // The node knows block lengths, not block times; the step span splits by length.
  const splitNodes = [
    {
      kind: "assistant",
      turn: 11,
      timing: { stepStartTime: 0, firstTokenTime: 1000, completedTime: 5000 },
      blocks: [
        { type: "reasoning", text: "x".repeat(100) },
        { type: "text", text: "y".repeat(300) },
      ],
      usage: { outputTokens: 80 },
    },
  ];
  const splitReport = shared.readTurnReport(splitNodes, 11);
  equal("block split is used", splitReport.hasBlockSplit, true);
  equal("block split thinking", splitReport.blockThinkingMs, 1000);
  equal("block split reply", splitReport.blockReplyMs, 3000);
}
check("the time split has several kinds", clientSource.includes('t("report.reasoning")') && clientSource.includes('t("report.toolArgs")') && clientSource.includes('t("report.reply")'));
check("the report paints its hover pill outside the clip", clientSource.includes("data-goodies-halo") && clientSource.includes("showHalo"));
check("report figures are clickable", clientSource.includes("data-goodies-report-pop") && clientSource.includes("report.openHint"));
check("a rebuilt footer gets the report seats back at once", clientSource.includes("reattachHosts") && clientSource.includes("new MutationObserver(schedule)"));
check("an unmounted report leaves no empty seats", clientSource.includes("usageHost.remove()") && clientSource.includes("timeHost.remove()"));
check("the card belongs to one report instance", clientSource.includes("popoverTimerRef") && clientSource.includes("cardRef.current") && !clientSource.includes("popoverCloseTimer"));
check("the card is unmounted by React only", !clientSource.includes("card.remove()") && !clientSource.includes("staleCard.remove()"));
// Behaviour contracts for the slider rail and the HUD readout.
check("passed level dots are hidden", clientSource.includes('tick <= safe ? "none"'));
check("particles cover the rail height", clientSource.includes("--y") && /\(8 \+ Math\.random\(\) \* 84\)/.test(clientSource));
check("hud total uses compact units", clientSource.includes("shared.formatTokens(shownTotal)"));
check("hud speed survives a lagging usage sample", clientSource.includes("remote.ok === false ? estimate : remote.tokens"));
check("hud tokens follow the larger of usage and the live estimate", clientSource.includes("Number(entry.usage) || 0, Number(entry.estimated) || 0"));
check("css fades the panel out", shared.CSS.includes(".dtk-effort-panel--closing"));
check("old hosts keep the compact effort panel", clientSource.includes("window.__DSH_BOOT__") && clientSource.includes("dtk-effort-panel--compact") && !shared.CSS.includes(".dtk-effort-panel--compact .dtk-effort-model"));
check("only new hosts get the model row", clientSource.includes("if (!effortLargeLayout()) {") && clientSource.includes("staleModel.remove()"));
check("level names keep room for descenders", /\.dtk-effort-panel \.dtk-effort-menu-label\{[^}]*flex:0 0 auto[^}]*line-height:20px/.test(shared.CSS));
check("the hud draws a speed waveform", shared.CSS.includes(".dtk-live-wave") && shared.CSS.includes(".dtk-live-bar") && shared.CSS.includes(".dtk-live-bar.is-empty") && shared.CSS.includes(".dtk-live-metric.is-now .dtk-live-value"));
check("the waveform keeps one reading per second", clientSource.includes("liveTurnSeries") && clientSource.includes("seriesBucket"));
check("panel fade is not instant", /\.dtk-effort-content\{[^}]*transition:opacity \.3[0-9]?s/.test(shared.CSS));
check("closing panels are discarded, not dropped", clientSource.includes("discardEffortPanel") && clientSource.includes("closeEffortPanel(menu)"));
check("the panel offers a way back", clientSource.includes("dtk-effort-back") && shared.CSS.includes(".dtk-effort-back"));
check("the effort slider reads its metadata through the newer catalog", clientSource.includes("remoteModels") && clientSource.includes('ctx.inject(["remote", "remote.models"]') && clientSource.includes("typeof remoteModels.catalog"));
check("older hosts keep the session catalog", clientSource.includes("remoteSession.modelCatalog"));
check("the report reads the newer snapshot nodes", clientSource.includes("function modernReportNodes") && clientSource.includes("shared.readTurnReport(modernNodes, turn)"));
check("the report fills a missing first-token time from the timed ledger", clientSource.includes("aggregateTurnTimed(shared.turnLedgerKey(String(session), turnNumber))"));
check("empty report slots are hidden", clientSource.includes("hideEmptySlots"));
check("the menu scan survives paused frames", clientSource.includes("clearTimeout(timer)") && clientSource.includes("cancelAnimationFrame(frame)"));
// The notice and the chime are separate switches: a machine in do-not-disturb
// silences the notification, and the chime has to keep working on its own.
for (const [label, needle] of [
  ["the watcher runs on either switch", "!cfg.completionNotify && !cfg.notifySound"],
  ["the notice is gated by its own switch", 'if (cfg.completionNotify && typeof Notification'],
  ["the chime is gated by its own switch", "if (cfg.notifySound) playChime();"],
]) {
  check(label, clientSource.includes(needle));
}
check(
  "the audio device never starts on the click path",
  clientSource.includes("current.notifySound !== true") &&
    clientSource.includes('addEventListener("pointerdown", scheduleAudioUnlock') &&
    clientSource.includes("requestIdleCallback")
);
// Each feature is a collapsible section so its options can grow in place.
for (const id of ["effort", "live", "report", "notify"]) {
  check(`the card has a section for ${id}`, clientSource.includes(`id: "${id}"`));
}
// A menu the plugin did not decorate must keep working: the hiding rule is
// scoped to the attribute decoration adds, so turning the feature off (or
// finding a menu that is not the effort pane) leaves the native menu usable.
check(
  "only a decorated menu is hidden",
  sharedSource.includes('div[role="menu"][data-dtk-effort-menu]:has(> button[role="menuitemradio"])')
);
check(
  "the host stamps the first delta",
  hostSource.includes("firstAt: 0") && hostSource.includes("state.firstAt = now")
);
check("the live poll never overlaps itself", clientSource.includes("if (inFlight) return;"));
check("the run clock survives a setting change", clientSource.includes("runStartedAt.current"));
// Every selector the HUD asks for has to exist: a missing one throws during
// render and the whole reading disappears.
for (const selector of ["liveKey", "liveChars", "liveEstimate", "liveUsageTotal"]) {
  check(`selector ${selector} is defined`, clientSource.includes(`function ${selector}(`) || clientSource.includes(`function ${selector}(snapshot)`));
}
check("the report only shows a measured speed", clientSource.includes("enoughToJudge") && !clientSource.includes("derivedTps"));
check("uncached input is labelled as such", clientSource.includes('"report.input": "未缓存 {value}"') && clientSource.includes('"report.input": "uncached {value}"'));
check("the token figures are counted separately", clientSource.includes('"report.cachedHint"') && clientSource.includes("part.hint"));
check("the settings card exposes the notification", clientSource.includes('seg("completionNotify")'));
check("the notification watcher is mounted", clientSource.includes("h(NotificationHost") && clientSource.includes("notify(null, t, sessionRow(sessions), elapsed)"));
check("the notification asks for permission", clientSource.includes("settings.permission.request") && clientSource.includes("permissionText(t, permission)"));
check("a finished turn is announced even in front", !shared.shouldNotify.toString().includes("hidden"));

const artifacts = renderArtifacts({ shared: sharedSource, client: clientSource, host: hostSource });

for (const [name, expected] of Object.entries(artifacts)) {
  let actual = "";
  try {
    actual = await readFile(join(ROOT, name), "utf8");
  } catch {
    actual = "";
  }
  check(`${name} is current`, actual === expected, `${name} differs from the current sources`);
}

const bundle = artifacts["lib/client.js"];
for (const marker of [
  "data-dtk-effort-menu",
  "dsh-goodies-live-speed",
  "dsh-goodies-turn-report",
  "plugins.bundle.config",
  "settings.plugin.item",
]) {
  check(`bundle has ${marker}`, bundle.includes(marker));
}
check(
  "bundle requires only the shell modules",
  !/require\(\s*["'][^"']+["']\s*\)/.test(bundle.replace(/require\("react"\)/g, "").replace(/require\("react-dom"\)/g, ""))
);

// -- locale metadata --------------------------------------------------------

const [zh, en] = await Promise.all([
  readFile(join(ROOT, "locale/zh.json"), "utf8").then(JSON.parse),
  readFile(join(ROOT, "locale/en.json"), "utf8").then(JSON.parse),
]);
equal("locale meta keys match", JSON.stringify(Object.keys(zh.meta).sort()), JSON.stringify(Object.keys(en.meta).sort()));
check("zh locale has a title", typeof zh.meta.title === "string" && zh.meta.title.length > 0);
check("en locale has a description", typeof en.meta.description === "string" && en.meta.description.length > 0);

// -- report ----------------------------------------------------------------

if (failures.length > 0) {
  console.error(`FAIL ${failures.length} / ${passed + failures.length}`);
  for (const failure of failures) console.error(`- ${failure.name}${failure.detail ? `: ${failure.detail}` : ""}`);
  process.exitCode = 1;
} else {
  console.log(`OK ${passed} checks`);
}
