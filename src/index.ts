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
	const clientId =
		input.client_name === "operator" ? "client_operator" : "client_ingest";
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
			input.client_name,
			input.client_name,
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
				input.client_name,
				input.client_name,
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
				input.client_name,
				input.client_name,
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
				input.client_name,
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
				input.client_name,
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
				input.client_name,
				input.client_name,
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
		return json({ error: "not_found" }, 404);
	},
} satisfies ExportedHandler;
