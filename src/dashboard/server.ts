import http from "node:http";
import type { AutomatonDatabase } from "../types.js";
import { syncSelfUpgradeState } from "../self-mod/self-upgrade.js";

export interface DashboardHandle {
  port: number;
  close(): Promise<void>;
}

interface DashboardOptions {
  db: AutomatonDatabase;
  name: string;
  model: string;
  localOnly: boolean;
  port: number;
}

function jsonResponse(response: http.ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(body);
}

function safeJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function snapshot(options: DashboardOptions): Record<string, unknown> {
  const { db } = options;
  const turns = db.getRecentTurns(8).map((turn) => ({
    id: turn.id,
    timestamp: turn.timestamp,
    state: turn.state,
    inputSource: turn.inputSource ?? null,
    thinking: turn.thinking.slice(0, 500),
    tools: turn.toolCalls.map((tool) => ({
      name: tool.name,
      error: tool.error ?? null,
      result: tool.error ? undefined : tool.result.slice(0, 300),
    })),
  }));

  let goals: unknown[] = [];
  let children: unknown[] = [];
  let activeTasks: unknown[] = [];
  let recentFailures: unknown[] = [];
  try {
    goals = db.raw
      .prepare("SELECT id, title, status, created_at AS createdAt FROM goals ORDER BY created_at DESC LIMIT 10")
      .all();
  } catch {
    // Older databases may not have orchestration tables yet.
  }
  try {
    children = db.getChildren().map((child) => ({
      name: child.name,
      status: child.status,
      createdAt: child.createdAt,
      // Never expose child addresses or sandbox identifiers in the dashboard.
    }));
  } catch {
    // Keep dashboard available even if child state is unavailable.
  }

  try {
    const taskRows = db.raw
      .prepare(
        `SELECT
           task.title AS title,
           task.status AS status,
           COALESCE(task.agent_role, 'generalist') AS role,
           task.retry_count AS retryCount,
           task.result AS result,
           goal.title AS goalTitle
         FROM task_graph task
         LEFT JOIN goals goal ON goal.id = task.goal_id
         ORDER BY task.created_at DESC
         LIMIT 30`,
      )
      .all() as Array<{
        title: string;
        status: string;
        role: string;
        retryCount: number;
        result: string | null;
        goalTitle: string | null;
      }>;

    const normalizeTask = (row: (typeof taskRows)[number]) => {
      const result = safeJson(row.result);
      const output = typeof result.output === "string" ? result.output.slice(0, 400) : null;
      return {
        title: row.title,
        status: row.status,
        role: row.role,
        retryCount: row.retryCount,
        goalTitle: row.goalTitle,
        evidence: output,
      };
    };

    activeTasks = taskRows
      .filter((row) => ["pending", "assigned", "running", "blocked"].includes(row.status))
      .slice(0, 12)
      .map(normalizeTask);
    recentFailures = taskRows
      .filter((row) => row.status === "failed")
      .slice(0, 8)
      .map(normalizeTask);
  } catch {
    // Older databases may not have task graph tables yet.
  }

  const economy = safeJson(db.getKV("nsat_economy_state"));
  const selfUpgrade = syncSelfUpgradeState(db.raw);
  const activeChildren = children.filter((child) => {
    const status = (child as { status?: string }).status;
    return status === "running" || status === "healthy";
  }).length;

  return {
    generatedAt: new Date().toISOString(),
    name: options.name,
    model: options.model,
    runtime: options.localOnly ? "local-only" : "production",
    state: db.getAgentState(),
    turns: db.getTurnCount(),
    activeChildren,
    totalChildren: children.length,
    economy: {
      accountingAsset: economy.accountingAsset ?? "NSAT",
      market: economy.market ?? {},
      liveObservation: economy.liveObservation ?? null,
      pendingRequests: Array.isArray(economy.requests)
        ? (economy.requests as Array<{ status?: string }>).filter((request) => request.status === "pending").length
        : 0,
    },
    selfUpgrade: selfUpgrade
      ? {
          id: selfUpgrade.id,
          goalId: selfUpgrade.goalId,
          objective: selfUpgrade.objective,
          lane: selfUpgrade.lane,
          status: selfUpgrade.status,
          createdAt: selfUpgrade.createdAt,
        }
      : null,
    work: {
      activeTasks,
      recentFailures,
      backlog: {
        nextIndex: Number.parseInt(db.getKV("autonomous.backlog.next_index") ?? "0", 10) || 0,
        lastGoal: safeJson(db.getKV("autonomous.backlog.last_goal")),
      },
    },
    goals,
    children,
    turnsRecent: turns,
  };
}

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>NSAT Automaton Dashboard</title>
  <style>
    :root { color-scheme: dark; --bg:#0b1220; --panel:#121c2e; --line:#263650; --text:#e7eefb; --muted:#9fb0ca; --ok:#55d187; --warn:#f4c95d; }
    * { box-sizing:border-box; }
    body { margin:0; padding:24px; background:var(--bg); color:var(--text); font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
    h1 { margin:0 0 6px; font-size:25px; } h2 { font-size:16px; margin:0 0 12px; }
    header { margin-bottom:18px; } header p { margin:4px 0; color:var(--muted); }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:12px; margin-bottom:14px; }
    .panel { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:16px; }
    .metric { font-size:23px; font-weight:650; } .label { color:var(--muted); font-size:12px; margin-bottom:5px; }
    .ok { color:var(--ok); } .warn { color:var(--warn); }
    table { width:100%; border-collapse:collapse; } th,td { text-align:left; border-bottom:1px solid var(--line); padding:8px 5px; vertical-align:top; } th { color:var(--muted); font-weight:500; }
    code, pre { white-space:pre-wrap; overflow-wrap:anywhere; color:#c8d7f5; } .empty { color:var(--muted); }
    #updated { color:var(--muted); font-size:12px; } .tool { color:#9ed3ff; }
  </style>
</head>
<body>
  <header><h1 id="name">NSAT Automaton</h1><p id="runtime"></p><p id="updated"></p></header>
  <section class="grid">
    <div class="panel"><div class="label">State</div><div class="metric" id="state">—</div></div>
    <div class="panel"><div class="label">Inference</div><div class="metric" id="model">—</div></div>
    <div class="panel"><div class="label">Turns</div><div class="metric" id="turns">—</div></div>
    <div class="panel"><div class="label">NSAT market</div><div class="metric" id="market">—</div></div>
  </section>
  <section class="grid">
    <div class="panel"><h2>Goals</h2><div id="goals" class="empty">Loading…</div></div>
    <div class="panel"><h2>Children</h2><div id="children" class="empty">Loading…</div></div>
  </section>
  <section class="panel"><h2>Self-upgrade</h2><div id="self-upgrade" class="empty">Loading…</div></section>
  <section class="grid">
    <div class="panel"><h2>Work queue</h2><div id="tasks" class="empty">Loading…</div></div>
    <div class="panel"><h2>Failures / backlog</h2><div id="failures" class="empty">Loading…</div></div>
  </section>
  <section class="panel"><h2>Recent turns</h2><div id="recent" class="empty">Loading…</div></section>
  <script>
    const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    async function refresh() {
      try {
        const data = await fetch('/api/status', {cache:'no-store'}).then((r) => r.json());
        document.getElementById('name').textContent = esc(data.name);
        document.getElementById('runtime').textContent = esc(data.runtime) + ' · ' + esc(data.model);
        document.getElementById('updated').textContent = 'Updated ' + esc(new Date(data.generatedAt).toLocaleString());
        const state = document.getElementById('state'); state.textContent = esc(data.state); state.className = 'metric ' + (data.state === 'running' ? 'ok' : 'warn');
        document.getElementById('model').textContent = esc(data.model);
        document.getElementById('turns').textContent = esc(data.turns);
        document.getElementById('market').textContent = esc(data.economy?.market?.NSAT?.status || 'Unpriced');
        document.getElementById('goals').innerHTML = (data.goals || []).length ? '<table><tr><th>Title</th><th>Status</th></tr>' + data.goals.map((g) => '<tr><td>' + esc(g.title) + '</td><td>' + esc(g.status) + '</td></tr>').join('') + '</table>' : '<span class="empty">No goals</span>';
        document.getElementById('children').innerHTML = '<div class="metric">' + esc(data.activeChildren) + ' / ' + esc(data.totalChildren) + '</div><div class="label">active children</div>';
        const selfUpgrade = data.selfUpgrade;
        document.getElementById('self-upgrade').innerHTML = selfUpgrade
          ? '<div class="metric ' + (selfUpgrade.status === 'completed' ? 'ok' : 'warn') + '">' + esc(selfUpgrade.status) + '</div><p>' + esc(selfUpgrade.objective) + '</p><div class="label">lane: ' + esc(selfUpgrade.lane) + '</div>'
          : '<span class="empty">No self-upgrade cycle queued</span>';
        const tasks = data.work?.activeTasks || [];
        document.getElementById('tasks').innerHTML = tasks.length ? '<table><tr><th>Task</th><th>Status</th><th>Role</th></tr>' + tasks.map((t) => '<tr><td>' + esc(t.title) + '</td><td>' + esc(t.status) + '</td><td>' + esc(t.role) + '</td></tr>').join('') + '</table>' : '<span class="empty">No queued tasks</span>';
        const failures = data.work?.recentFailures || [];
        const backlog = data.work?.backlog || {};
        const failureHtml = failures.length ? '<table><tr><th>Task</th><th>Evidence</th></tr>' + failures.map((t) => '<tr><td>' + esc(t.title) + '</td><td>' + esc(t.evidence || '—') + '</td></tr>').join('') + '</table>' : '<span class="empty">No recent failures</span>';
        document.getElementById('failures').innerHTML = failureHtml + '<p class="label">Next bounded backlog item: ' + esc(backlog.nextIndex) + '</p>';
        document.getElementById('recent').innerHTML = (data.turnsRecent || []).length ? '<table><tr><th>Time</th><th>Tools</th><th>Thought</th></tr>' + data.turnsRecent.slice().reverse().map((t) => '<tr><td>' + esc(new Date(t.timestamp).toLocaleTimeString()) + '</td><td class="tool">' + esc((t.tools || []).map((x) => x.name).join(', ') || '—') + '</td><td>' + esc(t.thinking || '—') + '</td></tr>').join('') + '</table>' : '<span class="empty">No turns</span>';
      } catch (error) { document.getElementById('updated').textContent = 'Dashboard unavailable: ' + error; }
    }
    refresh(); setInterval(refresh, 3000);
  </script>
</body>
</html>`;

export async function startDashboard(options: DashboardOptions): Promise<DashboardHandle> {
  const server = http.createServer((request, response) => {
    if (request.method !== "GET") {
      jsonResponse(response, 405, {error: "read-only dashboard"});
      return;
    }
    if (request.url === "/api/status") {
      jsonResponse(response, 200, snapshot(options));
      return;
    }
    if (request.url === "/" || request.url === "/index.html") {
      response.writeHead(200, {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"});
      response.end(DASHBOARD_HTML);
      return;
    }
    jsonResponse(response, 404, {error: "not found"});
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port, "127.0.0.1");
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : options.port;
  return {
    port,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}
