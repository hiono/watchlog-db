import { env } from "cloudflare:workers";

const API_VERSION = "v1";
const PAYLOAD_VERSION = 1;
const DB_SCHEMA_VERSION = 3;
const MAX_CANDIDATES = 200;

type CandidateKind = "explicit_final" | "max_completed";

interface FinalCandidate {
	provider_code?: string;
	provider_title_external_id: string;
	provider_title: string;
	provider_title_url?: string | null;
	provider_episode_external_id: string;
	provider_episode_title: string;
	provider_episode_url?: string | null;
	episode_no?: number | null;
	duration_seconds?: number | null;
	is_completed: boolean;
	candidate_kind: CandidateKind;
	official_site_url?: string | null;
	evidence?: Record<string, unknown>;
}

interface IngestPayload {
	payload_version: number;
	client_name: "ingest_client" | "operator";
	client_version?: string;
	idempotency_key?: string;
	candidates: FinalCandidate[];
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, {
		status,
		headers: { "cache-control": "no-store" },
	});
}

async function sha256(value: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(value),
	);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

async function authorized(request: Request, expected: string): Promise<boolean> {
	const header = request.headers.get("authorization") ?? "";
	const token = header.startsWith("Bearer ") ? header.slice(7) : "";
	if (!token || !expected) return false;
	return (await sha256(token)) === (await sha256(expected));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): value is string | null | undefined {
	return value === undefined || value === null || typeof value === "string";
}

function validCandidate(value: unknown): value is FinalCandidate {
	if (!isRecord(value)) return false;
	return (
		optionalString(value.provider_code) &&
		typeof value.provider_title_external_id === "string" &&
		value.provider_title_external_id.trim().length > 0 &&
		typeof value.provider_title === "string" &&
		value.provider_title.trim().length > 0 &&
		optionalString(value.provider_title_url) &&
		typeof value.provider_episode_external_id === "string" &&
		value.provider_episode_external_id.trim().length > 0 &&
		typeof value.provider_episode_title === "string" &&
		value.provider_episode_title.trim().length > 0 &&
		optionalString(value.provider_episode_url) &&
		(value.episode_no === undefined ||
			value.episode_no === null ||
			(Number.isInteger(value.episode_no) && Number(value.episode_no) >= 0)) &&
		(value.duration_seconds === undefined ||
			value.duration_seconds === null ||
			(Number.isInteger(value.duration_seconds) &&
				Number(value.duration_seconds) >= 0)) &&
		value.is_completed === true &&
		(value.candidate_kind === "explicit_final" ||
			value.candidate_kind === "max_completed") &&
		optionalString(value.official_site_url) &&
		(value.evidence === undefined || isRecord(value.evidence))
	);
}

function newId(prefix: string): string {
	return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
}

async function ingestFinalCandidates(request: Request): Promise<Response> {
	if (!(await authorized(request, env.INGEST_TOKEN))) {
		return json({ error: "unauthorized" }, 401);
	}

	let payload: unknown;
	try {
		payload = await request.json();
	} catch {
		return json({ error: "invalid_json" }, 400);
	}
	if (!isRecord(payload)) return json({ error: "invalid_payload" }, 400);
	if (payload.payload_version !== PAYLOAD_VERSION) {
		return json({ error: "unsupported_payload_version" }, 400);
	}
	if (payload.client_name !== "ingest_client" && payload.client_name !== "operator") {
		return json({ error: "invalid_client_name" }, 400);
	}
	if (
		!Array.isArray(payload.candidates) ||
		payload.candidates.length === 0 ||
		payload.candidates.length > MAX_CANDIDATES ||
		!payload.candidates.every(validCandidate)
	) {
		return json({ error: "invalid_candidates" }, 400);
	}
	if (
		(payload.client_version !== undefined &&
			typeof payload.client_version !== "string") ||
		(payload.idempotency_key !== undefined &&
			typeof payload.idempotency_key !== "string")
	) {
		return json({ error: "invalid_payload" }, 400);
	}

	const input = payload as unknown as IngestPayload;
	const providerCodes = new Set(
		input.candidates.map((candidate) => candidate.provider_code ?? "streaming"),
	);
	if (providerCodes.size !== 1) {
		return json({ error: "mixed_providers_not_supported" }, 400);
	}
	const providerCode = [...providerCodes][0];
	const provider = await env.DB.prepare(
		"SELECT code FROM providers WHERE code = ? AND is_active = 1 AND archived_at IS NULL",
	)
		.bind(providerCode)
		.first();
	if (!provider) return json({ error: "unknown_provider" }, 400);

	if (input.idempotency_key) {
		const existing = await env.DB.prepare(
			"SELECT id, received_count, changed_count FROM ingest_runs WHERE idempotency_key = ?",
		)
			.bind(input.idempotency_key)
			.first();
		if (existing) return json({ ok: true, duplicate: true, run: existing });
	}

	const runId = newId("run");
	const actor = input.client_name === "operator" ? "operator" : ((env as unknown as Row).INGEST_ACTOR as string) || "ingest_client";
	const clientId =
		input.client_name === "operator" ? "client_operator" : ((env as unknown as Row).INGEST_CLIENT_ID as string) || "client_ingest";
	const statements: D1PreparedStatement[] = [
		env.DB.prepare(
			`INSERT INTO ingest_runs
			 (id, provider_code, client_id, run_kind, completeness, received_count,
			  db_schema_version, payload_version, client_name, client_version, idempotency_key,
			  created_by, updated_by)
			 VALUES (?, ?, ?, 'final_candidates', 'partial', ?, ?, ?, ?, ?, ?, ?, ?)`,
		).bind(
			runId,
			providerCode,
			clientId,
			input.candidates.length,
			DB_SCHEMA_VERSION,
			PAYLOAD_VERSION,
			input.client_name,
			input.client_version ?? null,
			input.idempotency_key ?? null,
			actor,
			actor,
		),
	];

	let changed = 0;
	for (const candidate of input.candidates) {
		const titleId = newId("ptitle");
		const episodeId = newId("pepisode");
		const evidence = {
			...(candidate.evidence ?? {}),
			official_site_url: candidate.official_site_url ?? null,
		};
		const normalized = JSON.stringify(candidate);
		const payloadHash = await sha256(normalized);

		statements.push(
			env.DB.prepare(
				`INSERT INTO provider_titles
				 (id, provider_code, external_id, external_url, display_title, match_status,
				  availability_status, access_kind, created_by, updated_by)
				 VALUES (?, ?, ?, ?, ?, 'unmatched', 'available', 'unknown', ?, ?)
				 ON CONFLICT(provider_code, external_id) DO UPDATE SET
				  external_url = excluded.external_url,
				  display_title = excluded.display_title,
				  availability_status = 'available',
				  last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
				  disappeared_at = NULL,
				  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
				  updated_by = excluded.updated_by,
				  row_version = provider_titles.row_version + 1`,
			).bind(
				titleId,
				providerCode,
				candidate.provider_title_external_id,
				candidate.provider_title_url ?? null,
				candidate.provider_title,
				actor,
				actor,
			),
			env.DB.prepare(
				`INSERT INTO provider_episodes
				 (id, provider_title_id, external_id, external_url, display_title,
				  provider_episode_no, content_kind, match_status, duration_seconds,
				  created_by, updated_by)
				 SELECT ?, id, ?, ?, ?, ?, 'main', 'unmatched', ?, ?, ?
				 FROM provider_titles WHERE provider_code = ? AND external_id = ?
				 ON CONFLICT(provider_title_id, external_id) DO UPDATE SET
				  external_url = excluded.external_url,
				  display_title = excluded.display_title,
				  provider_episode_no = excluded.provider_episode_no,
				  duration_seconds = excluded.duration_seconds,
				  last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
				  disappeared_at = NULL,
				  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
				  updated_by = excluded.updated_by,
				  row_version = provider_episodes.row_version + 1`,
			).bind(
				episodeId,
				candidate.provider_episode_external_id,
				candidate.provider_episode_url ?? null,
				candidate.provider_episode_title,
				candidate.episode_no ?? null,
				candidate.duration_seconds ?? null,
				actor,
				actor,
				providerCode,
				candidate.provider_title_external_id,
			),
			env.DB.prepare(
				`INSERT INTO provider_observations
				 (id, ingest_run_id, provider_title_id, provider_episode_id,
				  duration_seconds, progress_ratio, is_completed, created_by)
				 SELECT ?, ?, pt.id, pe.id, ?, 1, 1, ?
				 FROM provider_titles pt
				 JOIN provider_episodes pe ON pe.provider_title_id = pt.id
				 WHERE pt.provider_code = ? AND pt.external_id = ? AND pe.external_id = ?`,
			).bind(
				newId("obs"),
				runId,
				candidate.duration_seconds ?? null,
				actor,
				providerCode,
				candidate.provider_title_external_id,
				candidate.provider_episode_external_id,
			),
			env.DB.prepare(
				`INSERT OR IGNORE INTO source_records
				 (id, provider_code, external_id, record_kind, payload_hash,
				  normalized_payload_json, ingest_run_id, created_by)
				 VALUES (?, ?, ?, 'episode', ?, ?, ?, ?)`,
			).bind(
				newId("src"),
				providerCode,
				candidate.provider_episode_external_id,
				payloadHash,
				normalized,
				runId,
				actor,
			),
			env.DB.prepare(
				`INSERT INTO final_assessments
				 (id, provider_episode_id, status, evidence_json, created_by, updated_by)
				 SELECT ?, pe.id, ?, ?, ?, ?
				 FROM provider_titles pt
				 JOIN provider_episodes pe ON pe.provider_title_id = pt.id
				 WHERE pt.provider_code = ? AND pt.external_id = ? AND pe.external_id = ?
				 ON CONFLICT(provider_episode_id, status)
				 WHERE provider_episode_id IS NOT NULL AND archived_at IS NULL
				   AND resolved_at IS NULL
				   AND status IN ('explicit_final', 'max_completed', 'needs_research')
				 DO UPDATE SET
				  evidence_json = excluded.evidence_json,
				  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
				  updated_by = excluded.updated_by,
				  row_version = final_assessments.row_version + 1`,
			).bind(
				newId("final"),
				candidate.candidate_kind,
				JSON.stringify(evidence),
				actor,
				actor,
				providerCode,
				candidate.provider_title_external_id,
				candidate.provider_episode_external_id,
			),
		);
		changed += 1;
	}

	statements.push(
		env.DB.prepare(
			`UPDATE ingest_runs
			 SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
			     changed_count = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
			 WHERE id = ?`,
		).bind(changed, runId),
		env.DB.prepare(
			`UPDATE clients
			 SET last_seen_version = ?, last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
			     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
			 WHERE id = ?`,
		).bind(input.client_version ?? null, clientId),
	);

	await env.DB.batch(statements);
	return json({
		ok: true,
		run_id: runId,
		received_count: input.candidates.length,
		changed_count: changed,
	});
}

async function createPairingCode(request: Request): Promise<Response> {
	if (!(await authorized(request, env.OPERATOR_TOKEN))) {
		return json({ error: "unauthorized" }, 401);
	}
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	const bytes = crypto.getRandomValues(new Uint8Array(8));
	const raw = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
	const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
	const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
	await env.DB.prepare(
		`INSERT INTO pairing_codes (id, code_hash, purpose, expires_at, created_by)
		 VALUES (?, ?, 'ingest_token', ?, 'operator')`,
	)
		.bind(newId("pair"), await sha256(raw), expiresAt)
		.run();
	return json({ ok: true, code, expires_at: expiresAt });
}

async function exchangePairingCode(request: Request): Promise<Response> {
	let payload: unknown;
	try {
		payload = await request.json();
	} catch {
		return json({ error: "invalid_json" }, 400);
	}
	if (!isRecord(payload) || typeof payload.code !== "string") {
		return json({ error: "invalid_code" }, 400);
	}
	const raw = payload.code.toUpperCase().replace(/[^A-Z0-9]/g, "");
	if (raw.length !== 8) return json({ error: "invalid_code" }, 400);
	const row = await env.DB.prepare(
		`SELECT id, expires_at, used_at, attempts FROM pairing_codes
		 WHERE code_hash = ? AND purpose = 'ingest_token'`,
	)
		.bind(await sha256(raw))
		.first<{ id: string; expires_at: string; used_at: string | null; attempts: number }>();
	if (!row || row.used_at || row.attempts >= 5 || Date.parse(row.expires_at) <= Date.now()) {
		return json({ error: "invalid_or_expired_code" }, 401);
	}
	const updated = await env.DB.prepare(
		`UPDATE pairing_codes
		 SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), attempts = attempts + 1
		 WHERE id = ? AND used_at IS NULL AND attempts < 5`,
	)
		.bind(row.id)
		.run();
	if (!updated.meta.changes) return json({ error: "invalid_or_expired_code" }, 401);
	return json({ ok: true, ingest_token: env.INGEST_TOKEN });
}

async function listFinalCandidates(request: Request): Promise<Response> {
	if (!(await authorized(request, env.OPERATOR_TOKEN))) {
		return json({ error: "unauthorized" }, 401);
	}
	const result = await env.DB.prepare(
		`SELECT fa.id, fa.status, fa.evidence_json, fa.created_at, fa.updated_at,
		        pt.provider_code, pt.external_id AS provider_title_external_id,
		        pt.display_title AS provider_title, pt.external_url AS provider_title_url,
		        pe.external_id AS provider_episode_external_id,
		        pe.display_title AS provider_episode_title,
		        pe.external_url AS provider_episode_url,
		        pe.provider_episode_no AS episode_no, pe.duration_seconds
		 FROM final_assessments fa
		 JOIN provider_episodes pe ON pe.id = fa.provider_episode_id
		 JOIN provider_titles pt ON pt.id = pe.provider_title_id
		 WHERE fa.archived_at IS NULL AND fa.resolved_at IS NULL
		   AND fa.status IN ('explicit_final', 'max_completed', 'needs_research')
		 ORDER BY fa.created_at, pt.display_title, pe.provider_episode_no`,
	).all();
	return json({ ok: true, candidates: result.results });
}


// ---- operator API ----
type Row = Record<string, unknown>;
const MEDIA_TYPES = ["series", "movie", "special", "other"];
const CYCLE_STATUSES = ["want", "watching", "completed", "paused", "dropped"];
const EDITION_KINDS = ["original", "broadcast", "streaming", "theatrical", "other"];
const TOTAL_STATUSES = ["unknown", "planned", "confirmed"];

function normalizeTitle(value: string): string {
	return value.normalize("NFKC").toLowerCase().replace(/[\s　・:：\-—–~〜!！?？「」『』【】()（）[\]]/g, "");
}
function validDate(value: unknown): value is string {
	return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}
async function readJson(request: Request): Promise<Row | null> {
	try { const v = await request.json(); return isRecord(v) ? v : null; } catch { return null; }
}
function audit(entityType: string, entityId: string, action: string, after: unknown): D1PreparedStatement {
	return env.DB.prepare(
		`INSERT INTO audit_log (id, entity_type, entity_id, action, actor, after_json)
		 VALUES (?, ?, ?, ?, 'operator', ?)`,
	).bind(newId("audit"), entityType, entityId, action, JSON.stringify(after ?? {}));
}
function outbox(entityType: string, entityId: string): D1PreparedStatement {
	return env.DB.prepare(
		`INSERT INTO outbox_events (id, event_type, entity_type, entity_id, payload_json, created_by, updated_by)
		 VALUES (?, 'projection_requested', ?, ?, '{}', 'operator', 'operator')`,
	).bind(newId("outbox"), entityType, entityId);
}
async function operator(request: Request): Promise<boolean> {
	return authorized(request, env.OPERATOR_TOKEN);
}

async function searchWorks(request: Request, url: URL): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const query = url.searchParams.get("query") ?? "";
	const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50) || 50, 1), 200);
	const like = `%${normalizeTitle(query)}%`;
	const result = await env.DB.prepare(
		`SELECT w.id, w.media_type, w.canonical_title, w.original_title, w.first_release_year,
		        e.id AS edition_id, e.label AS edition_label, e.total_episodes, e.total_status, e.official_url,
		        vc.id AS cycle_id, vc.cycle_no, vc.status, vc.current_episode_no, vc.completed_on
		 FROM works w
		 LEFT JOIN editions e ON e.work_id = w.id AND e.archived_at IS NULL
		 LEFT JOIN viewing_cycles vc ON vc.work_id = w.id AND vc.archived_at IS NULL
		   AND (vc.edition_id IS NULL OR vc.edition_id = e.id)
		 WHERE w.archived_at IS NULL AND (? = '' OR w.normalized_title LIKE ? OR w.canonical_title LIKE ?)
		 ORDER BY w.canonical_title, vc.cycle_no LIMIT ?`,
	).bind(query, like, `%${query}%`, limit).all();
	return json({ ok: true, works: result.results });
}

async function createWork(request: Request): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const body = await readJson(request);
	if (!body || typeof body.title !== "string" || !body.title.trim()) return json({ error: "invalid_title" }, 400);
	const mediaType = typeof body.media_type === "string" ? body.media_type : "series";
	if (!MEDIA_TYPES.includes(mediaType)) return json({ error: "invalid_media_type" }, 400);
	const normalized = normalizeTitle(body.title);
	if (body.force_new !== true) {
		const existing = await env.DB.prepare(
			"SELECT id, media_type, canonical_title FROM works WHERE normalized_title = ? AND media_type = ? AND archived_at IS NULL",
		).bind(normalized, mediaType).all();
		if (existing.results.length) return json({ error: "duplicate_candidates", candidates: existing.results }, 409);
	}
	const id = newId("work");
	const editionId = newId("edition");
	const statements = [
		env.DB.prepare(
			`INSERT INTO works (id, media_type, canonical_title, normalized_title, original_title, first_release_year, notes, created_by, updated_by)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 'operator', 'operator')`,
		).bind(id, mediaType, body.title.trim(), normalized,
			typeof body.original_title === "string" ? body.original_title : null,
			Number.isInteger(body.first_release_year) ? body.first_release_year : null,
			typeof body.notes === "string" ? body.notes : null),
	];
	if (body.create_edition !== false) {
		statements.push(env.DB.prepare(
			`INSERT INTO editions (id, work_id, label, edition_kind, total_episodes, total_status, official_url, total_source_url, total_verified_at, created_by, updated_by)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'operator', 'operator')`,
		).bind(editionId, id,
			typeof body.edition_label === "string" ? body.edition_label : "default",
			EDITION_KINDS.includes(String(body.edition_kind)) ? body.edition_kind : "other",
			Number.isInteger(body.total_episodes) ? body.total_episodes : null,
			TOTAL_STATUSES.includes(String(body.total_status)) ? body.total_status : (Number.isInteger(body.total_episodes) ? "confirmed" : "unknown"),
			typeof body.official_url === "string" ? body.official_url : null,
			typeof body.total_source_url === "string" ? body.total_source_url : null,
			Number.isInteger(body.total_episodes) ? new Date().toISOString() : null));
	}
	statements.push(audit("work", id, "created", body), outbox("work", id));
	await env.DB.batch(statements);
	return json({ ok: true, work_id: id, edition_id: body.create_edition === false ? null : editionId }, 201);
}

async function patchWork(request: Request, id: string): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const body = await readJson(request);
	if (!body) return json({ error: "invalid_json" }, 400);
	const sets: string[] = []; const values: unknown[] = [];
	if (typeof body.title === "string" && body.title.trim()) { sets.push("canonical_title = ?", "normalized_title = ?"); values.push(body.title.trim(), normalizeTitle(body.title)); }
	if (typeof body.media_type === "string" && MEDIA_TYPES.includes(body.media_type)) { sets.push("media_type = ?"); values.push(body.media_type); }
	if (body.original_title === null || typeof body.original_title === "string") { sets.push("original_title = ?"); values.push(body.original_title); }
	if (body.first_release_year === null || Number.isInteger(body.first_release_year)) { sets.push("first_release_year = ?"); values.push(body.first_release_year); }
	if (body.notes === null || typeof body.notes === "string") { sets.push("notes = ?"); values.push(body.notes); }
	if (body.archived === true) sets.push("archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
	if (!sets.length) return json({ error: "no_changes" }, 400);
	const result = await env.DB.prepare(
		`UPDATE works SET ${sets.join(", ")}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'operator', row_version = row_version + 1 WHERE id = ? AND archived_at IS NULL`,
	).bind(...values, id).run();
	if (!result.meta.changes) return json({ error: "not_found" }, 404);
	await env.DB.batch([audit("work", id, "updated", body), outbox("work", id)]);
	return json({ ok: true, work_id: id });
}

async function mergeWork(request: Request, id: string): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const body = await readJson(request);
	const into = body && typeof body.into_work_id === "string" ? body.into_work_id : "";
	if (!into || into === id) return json({ error: "invalid_into_work_id" }, 400);
	const target = await env.DB.prepare("SELECT id FROM works WHERE id = ? AND archived_at IS NULL").bind(into).first();
	if (!target) return json({ error: "target_not_found" }, 404);
	await env.DB.batch([
		env.DB.prepare("PRAGMA defer_foreign_keys = ON"),
		env.DB.prepare("UPDATE editions SET work_id = ?, updated_by = 'operator' WHERE work_id = ?").bind(into, id),
		env.DB.prepare("UPDATE seasons SET work_id = ?, updated_by = 'operator' WHERE work_id = ?").bind(into, id),
		env.DB.prepare("UPDATE viewing_cycles SET work_id = ?, updated_by = 'operator' WHERE work_id = ?").bind(into, id),
		env.DB.prepare("UPDATE work_aliases SET work_id = ?, updated_by = 'operator' WHERE work_id = ?").bind(into, id),
		env.DB.prepare("UPDATE provider_titles SET work_id = ?, updated_by = 'operator' WHERE work_id = ?").bind(into, id),
		env.DB.prepare("UPDATE registrations SET work_id = ?, updated_by = 'operator' WHERE work_id = ?").bind(into, id),
		env.DB.prepare("UPDATE match_candidates SET candidate_work_id = ?, updated_by = 'operator' WHERE candidate_work_id = ?").bind(into, id),
		env.DB.prepare("UPDATE works SET merged_into_work_id = ?, archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'operator' WHERE id = ?").bind(into, id),
		audit("work", id, "merged", { into_work_id: into }), outbox("work", into),
	]);
	return json({ ok: true, merged_into_work_id: into });
}

async function patchEdition(request: Request, id: string): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const body = await readJson(request);
	if (!body) return json({ error: "invalid_json" }, 400);
	const sets: string[] = []; const values: unknown[] = [];
	if (typeof body.label === "string" && body.label.trim()) { sets.push("label = ?"); values.push(body.label.trim()); }
	if (body.total_episodes === null || (Number.isInteger(body.total_episodes) && Number(body.total_episodes) > 0)) { sets.push("total_episodes = ?"); values.push(body.total_episodes); }
	if (typeof body.total_status === "string" && TOTAL_STATUSES.includes(body.total_status)) { sets.push("total_status = ?"); values.push(body.total_status); }
	if (body.official_url === null || typeof body.official_url === "string") { sets.push("official_url = ?"); values.push(body.official_url); }
	if (body.total_source_url === null || typeof body.total_source_url === "string") { sets.push("total_source_url = ?"); values.push(body.total_source_url); }
	if (body.total_note === null || typeof body.total_note === "string") { sets.push("total_note = ?"); values.push(body.total_note); }
	if (Number.isInteger(body.total_episodes)) sets.push("total_verified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
	if (!sets.length) return json({ error: "no_changes" }, 400);
	const result = await env.DB.prepare(
		`UPDATE editions SET ${sets.join(", ")}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'operator', row_version = row_version + 1 WHERE id = ? AND archived_at IS NULL`,
	).bind(...values, id).run();
	if (!result.meta.changes) return json({ error: "not_found" }, 404);
	await env.DB.batch([audit("edition", id, "updated", body), outbox("edition", id)]);
	return json({ ok: true, edition_id: id });
}

async function createCycle(request: Request): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const body = await readJson(request);
	if (!body || typeof body.work_id !== "string") return json({ error: "invalid_work_id" }, 400);
	const status = typeof body.status === "string" ? body.status : "want";
	if (!CYCLE_STATUSES.includes(status)) return json({ error: "invalid_status" }, 400);
	if (status === "completed" && !validDate(body.completed_on)) return json({ error: "completed_on_required" }, 400);
	const editionId = typeof body.edition_id === "string" ? body.edition_id : null;
	const max = await env.DB.prepare(
		"SELECT coalesce(max(cycle_no), 0) AS n FROM viewing_cycles WHERE work_id = ? AND coalesce(edition_id, '') = coalesce(?, '') AND archived_at IS NULL",
	).bind(body.work_id, editionId).first<{ n: number }>();
	const id = newId("cycle");
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO viewing_cycles (id, work_id, edition_id, cycle_no, status, current_episode_no, started_on, completed_on, rating, notes, created_by, updated_by)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'operator', 'operator')`,
		).bind(id, body.work_id, editionId, (max?.n ?? 0) + 1, status,
			Number.isInteger(body.current_episode_no) ? body.current_episode_no : null,
			validDate(body.started_on) ? body.started_on : null,
			validDate(body.completed_on) ? body.completed_on : null,
			typeof body.rating === "number" ? body.rating : null,
			typeof body.notes === "string" ? body.notes : null),
		audit("viewing_cycle", id, "created", body), outbox("viewing_cycle", id),
	]);
	return json({ ok: true, cycle_id: id, cycle_no: (max?.n ?? 0) + 1 }, 201);
}

async function patchCycle(request: Request, id: string): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const body = await readJson(request);
	if (!body) return json({ error: "invalid_json" }, 400);
	const sets: string[] = []; const values: unknown[] = [];
	if (typeof body.status === "string" && CYCLE_STATUSES.includes(body.status)) { sets.push("status = ?"); values.push(body.status); }
	if (body.current_episode_no === null || Number.isInteger(body.current_episode_no)) { sets.push("current_episode_no = ?"); values.push(body.current_episode_no); }
	if (body.started_on === null || validDate(body.started_on)) { sets.push("started_on = ?"); values.push(body.started_on); }
	if (body.completed_on === null || validDate(body.completed_on)) { sets.push("completed_on = ?"); values.push(body.completed_on); }
	if (body.rating === null || typeof body.rating === "number") { sets.push("rating = ?"); values.push(body.rating); }
	if (body.notes === null || typeof body.notes === "string") { sets.push("notes = ?"); values.push(body.notes); }
	if (body.archived === true) sets.push("archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
	if (!sets.length) return json({ error: "no_changes" }, 400);
	const result = await env.DB.prepare(
		`UPDATE viewing_cycles SET ${sets.join(", ")}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'operator', row_version = row_version + 1 WHERE id = ? AND archived_at IS NULL`,
	).bind(...values, id).run();
	if (!result.meta.changes) return json({ error: "not_found" }, 404);
	await env.DB.batch([audit("viewing_cycle", id, "updated", body), outbox("viewing_cycle", id)]);
	return json({ ok: true, cycle_id: id });
}

async function createViewingEvent(request: Request): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const body = await readJson(request);
	if (!body || typeof body.viewing_cycle_id !== "string") return json({ error: "invalid_viewing_cycle_id" }, 400);
	const eventType = typeof body.event_type === "string" ? body.event_type : "note";
	if (!["started", "progress", "completed", "manual_completed", "note"].includes(eventType)) return json({ error: "invalid_event_type" }, 400);
	const id = newId("event");
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO viewing_events (id, viewing_cycle_id, event_type, dedupe_key, notes, created_by)
			 VALUES (?, ?, ?, ?, ?, 'operator')`,
		).bind(id, body.viewing_cycle_id, eventType,
			typeof body.dedupe_key === "string" ? body.dedupe_key : null,
			typeof body.notes === "string" ? body.notes : null),
		audit("viewing_cycle", body.viewing_cycle_id, "event_created", body),
		outbox("viewing_cycle", body.viewing_cycle_id),
	]);
	return json({ ok: true, event_id: id }, 201);
}

async function resolveFinal(request: Request, id: string): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const body = await readJson(request);
	if (!body || !["final_confirmed", "not_final", "needs_research"].includes(String(body.status))) {
		return json({ error: "invalid_status" }, 400);
	}
	const resolved = body.status === "needs_research" ? null : new Date().toISOString();
	const result = await env.DB.prepare(
		`UPDATE final_assessments SET status = ?, edition_id = coalesce(?, edition_id),
		 evidence_json = coalesce(?, evidence_json), checked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		 resolved_at = ?, resolution_note = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
		 updated_by = 'operator', row_version = row_version + 1
		 WHERE id = ? AND archived_at IS NULL`,
	).bind(body.status,
		typeof body.edition_id === "string" ? body.edition_id : null,
		isRecord(body.evidence) ? JSON.stringify(body.evidence) : null,
		resolved,
		typeof body.resolution_note === "string" ? body.resolution_note : null,
		id).run();
	if (!result.meta.changes) return json({ error: "not_found" }, 404);
	await env.DB.batch([audit("final_assessment", id, "resolved", body)]);
	return json({ ok: true, final_assessment_id: id, status: body.status });
}


async function exportJson(request: Request): Promise<Response> {
	if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
	const rows = await env.DB.prepare(
		`SELECT w.id AS work_id, w.media_type, w.canonical_title, w.original_title, w.first_release_year,
		        e.id AS edition_id, e.label AS edition_label, e.total_episodes, e.total_status, e.official_url,
		        vc.id AS cycle_id, vc.cycle_no, vc.status, vc.current_episode_no, vc.started_on, vc.completed_on, vc.rating, vc.notes
		 FROM viewing_cycles vc
		 JOIN works w ON w.id = vc.work_id
		 LEFT JOIN editions e ON e.id = vc.edition_id
		 WHERE vc.archived_at IS NULL AND w.archived_at IS NULL
		 ORDER BY vc.completed_on, w.canonical_title, vc.cycle_no`,
	).all();
	return json({ ok: true, schema_name: "watchlog-db", db_schema_version: DB_SCHEMA_VERSION,
		exported_at: new Date().toISOString(), count: rows.results.length, rows: rows.results });
}


// ---- viewer projection (scheduled, no operator client involved) ----
async function viewerFetch(path: string, init: RequestInit): Promise<Row> {
	const envRow = env as unknown as Row;
	const response = await fetch(`https://api.notion.com${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${envRow.VIEWER_TOKEN}`,
			"notion-version": "2025-09-03",
			"content-type": "application/json",
		},
	});
	const data = (await response.json()) as Row;
	if (!response.ok) throw new Error(`viewer ${response.status}: ${JSON.stringify(data).slice(0, 300)}`);
	return data;
}
function viewerProperties(row: Row): Row {
	const text = (v: unknown) => [{ type: "text", text: { content: String(v) } }];
	const p: Row = {
		Title: { title: text(row.canonical_title) },
		Media: { select: { name: row.media_type } },
		Status: { select: { name: row.status } },
		Cycle: { number: row.cycle_no },
		"Work ID": { rich_text: text(row.work_id) },
		"Cycle ID": { rich_text: text(row.cycle_id) },
	};
	if (row.edition_id) p["Edition ID"] = { rich_text: text(row.edition_id) };
	if (row.current_episode_no !== null) p.Current = { number: row.current_episode_no };
	if (row.total_episodes !== null) p.Total = { number: row.total_episodes };
	if (row.official_url) p["Official URL"] = { url: row.official_url };
	if (row.completed_on) p.Completed = { date: { start: row.completed_on } };
	return p;
}
async function projectCycle(cycleId: string): Promise<void> {
	const envRow = env as unknown as Row;
	const row = await env.DB.prepare(
		`SELECT w.id AS work_id, w.media_type, w.canonical_title, e.id AS edition_id,
		        e.total_episodes, e.official_url, vc.id AS cycle_id, vc.cycle_no, vc.status,
		        vc.current_episode_no, vc.completed_on
		 FROM viewing_cycles vc JOIN works w ON w.id = vc.work_id
		 LEFT JOIN editions e ON e.id = vc.edition_id
		 WHERE vc.id = ? AND vc.archived_at IS NULL AND w.archived_at IS NULL`,
	).bind(cycleId).first<Row>();
	if (!row) return;
	const found = await viewerFetch(`/v1/data_sources/${envRow.VIEWER_DATA_SOURCE_ID}/query`, {
		method: "POST",
		body: JSON.stringify({ filter: { property: "Cycle ID", rich_text: { equals: cycleId } }, page_size: 1 }),
	});
	const results = (found.results as Row[]) ?? [];
	let pageId: string;
	if (results.length) {
		pageId = String(results[0].id);
		await viewerFetch(`/v1/pages/${pageId}`, { method: "PATCH", body: JSON.stringify({ properties: viewerProperties(row) }) });
	} else {
		const created = await viewerFetch("/v1/pages", {
			method: "POST",
			body: JSON.stringify({ parent: { data_source_id: envRow.VIEWER_DATA_SOURCE_ID }, properties: viewerProperties(row) }),
		});
		pageId = String(created.id);
	}
	await env.DB.prepare(
		`INSERT INTO projection_state (id, entity_type, entity_id, external_page_id, sync_status, last_synced_at, created_by, updated_by)
		 VALUES (?, 'viewing_cycle', ?, ?, 'synced', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'system', 'system')
		 ON CONFLICT(entity_type, entity_id) WHERE archived_at IS NULL DO UPDATE SET
		  external_page_id = excluded.external_page_id, sync_status = 'synced',
		  last_synced_at = excluded.last_synced_at, last_error = NULL,
		  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_by = 'system'`,
	).bind(newId("proj"), cycleId, pageId).run();
}
async function runProjection(): Promise<{ processed: number; failed: number }> {
	const envRow = env as unknown as Row;
	if (!envRow.VIEWER_TOKEN || !envRow.VIEWER_DATA_SOURCE_ID) return { processed: 0, failed: 0 };
	const events = await env.DB.prepare(
		`SELECT id, entity_type, entity_id FROM outbox_events
		 WHERE status IN ('pending', 'error') AND available_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
		 ORDER BY created_at LIMIT 50`,
	).all<Row>();
	let processed = 0; let failed = 0;
	for (const event of events.results) {
		try {
			let cycleIds: string[] = [];
			if (event.entity_type === "viewing_cycle") cycleIds = [String(event.entity_id)];
			else if (event.entity_type === "work" || event.entity_type === "edition") {
				const col = event.entity_type === "work" ? "work_id" : "edition_id";
				const rows = await env.DB.prepare(
					`SELECT id FROM viewing_cycles WHERE ${col} = ? AND archived_at IS NULL`,
				).bind(event.entity_id).all<Row>();
				cycleIds = rows.results.map((r) => String(r.id));
			}
			for (const cycleId of cycleIds) await projectCycle(cycleId);
			await env.DB.prepare(
				`UPDATE outbox_events SET status = 'synced', processed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
				 attempt_count = attempt_count + 1, last_error = NULL, updated_by = 'system' WHERE id = ?`,
			).bind(event.id).run();
			processed += 1;
		} catch (error) {
			failed += 1;
			await env.DB.prepare(
				`UPDATE outbox_events SET status = 'error', attempt_count = attempt_count + 1,
				 last_error = ?, available_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+5 minutes'), updated_by = 'system' WHERE id = ?`,
			).bind(String(error).slice(0, 500), event.id).run();
		}
	}
	return { processed, failed };
}

export default {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (request.method === "GET" && url.pathname === "/health") {
			return json({
				ok: true,
				service: "watchlog-db",
				api_version: API_VERSION,
				payload_version: PAYLOAD_VERSION,
				db_schema_version: DB_SCHEMA_VERSION,
			});
		}
		if (
			request.method === "POST" &&
			url.pathname === "/v1/ingest/final-candidates"
		) {
			return ingestFinalCandidates(request);
		}
		if (request.method === "POST" && url.pathname === "/v1/pairing-codes") {
			return createPairingCode(request);
		}
		if (request.method === "POST" && url.pathname === "/v1/pairing/exchange") {
			return exchangePairingCode(request);
		}
		if (request.method === "GET" && url.pathname === "/v1/candidates/final") {
			return listFinalCandidates(request);
		}
		if (request.method === "GET" && url.pathname === "/v1/works") return searchWorks(request, url);
		if (request.method === "POST" && url.pathname === "/v1/works") return createWork(request);
		if (request.method === "POST" && url.pathname === "/v1/viewing-cycles") return createCycle(request);
		if (request.method === "POST" && url.pathname === "/v1/viewing-events") return createViewingEvent(request);
		const workMatch = url.pathname.match(/^\/v1\/works\/([^/]+)$/);
		if (request.method === "PATCH" && workMatch) return patchWork(request, decodeURIComponent(workMatch[1]));
		const mergeMatch = url.pathname.match(/^\/v1\/works\/([^/]+)\/merge$/);
		if (request.method === "POST" && mergeMatch) return mergeWork(request, decodeURIComponent(mergeMatch[1]));
		const editionMatch = url.pathname.match(/^\/v1\/editions\/([^/]+)$/);
		if (request.method === "PATCH" && editionMatch) return patchEdition(request, decodeURIComponent(editionMatch[1]));
		const cycleMatch = url.pathname.match(/^\/v1\/viewing-cycles\/([^/]+)$/);
		if (request.method === "PATCH" && cycleMatch) return patchCycle(request, decodeURIComponent(cycleMatch[1]));
		const finalMatch = url.pathname.match(/^\/v1\/final-assessments\/([^/]+)\/resolve$/);
		if (request.method === "POST" && finalMatch) return resolveFinal(request, decodeURIComponent(finalMatch[1]));
		if (request.method === "GET" && url.pathname === "/v1/export.json") return exportJson(request);
		if (request.method === "POST" && url.pathname === "/v1/projection/run") {
			if (!(await operator(request))) return json({ error: "unauthorized" }, 401);
			return json({ ok: true, ...(await runProjection()) });
		}
		return json({ error: "not_found" }, 404);
	},
	async scheduled(): Promise<void> { await runProjection(); },
} satisfies ExportedHandler;
