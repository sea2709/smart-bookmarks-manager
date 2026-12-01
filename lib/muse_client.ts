// Muse Ember cloud client (OpenAI Responses API, via the OpenAI SDK).
// Configured from local storage; throws on missing config/unreachable so the
// background can fall back to rule-based placement.
import { OpenAI } from 'openai';
import { API_BASE_URL, MUSE_MODEL } from './defaults';
import { isProtectedSnapshotFolder, isReservedFolderName } from './protected';

// Build a client from local-storage settings; missing fields mean fallback, not crash.
export class MuseClient {
  private client: OpenAI | null;
  model: string;

  constructor(opts?: MuseClientOptions) {
    const apiKey = (opts && opts.apiKey) || '';
    const baseUrl = ((opts && opts.baseUrl) || '').replace(/\/$/, '');
    this.model = (opts && opts.model) || '';
    // The SDK needs all three fields; stashing a null client keeps
    // isConfigured() honest without throwing in the constructor.
    this.client =
      apiKey && baseUrl
        ? new OpenAI({ apiKey: apiKey, baseURL: baseUrl, dangerouslyAllowBrowser: true })
        : null;
  }

  // Whether key/base/model are all present; background uses this to decide Muse vs fallback.
  isConfigured(): boolean {
    return Boolean(this.client && this.model);
  }

  // TODO: Improve the per-request instructions (role phrasing, output hints) as accuracy data comes in.
  // Call the Responses API through the OpenAI SDK with per-request
  // instructions; rejects on API error so callers can fall back.
  _fetchResponse(
    instructions: string,
    messages: Array<{ role: string; content: string }>,
    opts?: { timeoutMs?: number },
  ): Promise<any> {
    if (!this.isConfigured() || !this.client)
      return Promise.reject(
        new Error('Muse Ember not configured (key, base URL, model required).'),
      );
    const timeoutMs = (opts && opts.timeoutMs) || 15000;
    // text.format json_object keeps the model on strict JSON for _parseJson.
    return this.client.responses.create(
      {
        model: this.model,
        instructions: instructions,
        input: messages as any,
        text: { format: { type: 'json_object' } },
      },
      { timeout: timeoutMs },
    );
  }

  // Extract JSON from the Responses API output; tolerates model fences.
  _parseJson(data: any): any {
    const content = data && data.output_text;
    if (typeof content !== 'string') throw new Error('Unexpected Muse Ember response shape.');
    const cleaned = content
      .trim()
      .replace(/^```(?:json)?/i, '')
      .replace(/```$/, '')
      .trim();
    return JSON.parse(cleaned);
  }

  // Coerce a model-emitted move index to a non-negative integer; invalid values are dropped so the move falls back to append/re-parent.
  _parseMoveIndex(value: unknown): number | undefined {
    const n = typeof value === 'string' ? Number(value) : (value as number);
    if (typeof n !== 'number' || !Number.isFinite(n)) return undefined;
    const i = Math.trunc(n);
    return i >= 0 ? i : undefined;
  }

  // Build the classify() user text: user hint plus the input block. Legacy templates with {{...}} placeholders are substituted in place instead of appended.
  buildClassifyUser(template: string, input: ClassifyInput): string {
    // Shared categories JSON for both the legacy and appended paths.
    const categories = (input.categories || []).map((c: Category) => {
      return { id: c.id, name: c.title, path: c.path || c.title };
    });
    const excerpt = (input.excerpt || '').slice(0, 3000);
    const hasPlaceholder =
      template.indexOf('{{title}}') >= 0 ||
      template.indexOf('{{url}}') >= 0 ||
      template.indexOf('{{excerpt}}') >= 0 ||
      template.indexOf('{{categories}}') >= 0;
    if (hasPlaceholder) {
      return template
        .split('{{title}}')
        .join(input.title || '')
        .split('{{url}}')
        .join(input.url || '')
        .split('{{excerpt}}')
        .join(excerpt)
        .split('{{categories}}')
        .join(JSON.stringify(categories));
    }
    // No placeholders: append the input block so basic prompts never lose the data.
    const inputs = [
      'Inputs:',
      'Title: ' + (input.title || ''),
      'URL: ' + (input.url || ''),
      'Excerpt: ' + excerpt,
      'Existing folders (exhaustive for this bucket incl. nested, reuse by id if name/path matches): ' +
        JSON.stringify(categories),
    ].join('\n');
    const hint = (template || '').trim();
    return hint ? hint + '\n\n' + inputs : inputs;
  }

  // Ask Muse to pick an existing folder or propose a new category name.
  classify(input: ClassifyInput, classifierPrompt: string): Promise<ClassifyResult> {
    const user = this.buildClassifyUser(classifierPrompt, input);
    // Invariant rules live here so the editable prompt is only a hint; inputs are appended in buildClassifyUser() for basic prompts.
    const instructions = [
      'You are a bookmark classifier for a Chrome extension.',
      'You are given: title, URL, a short content excerpt (may be empty on restricted pages), and the exhaustive list of existing folders (id + name + path) in the target bucket, including nested folders. Path disambiguates same titles in different parents. This list is complete.',
      'Rules:',
      '1. If one existing folder clearly fits — including nested folders — return its id as folderId and newCategoryName null. Use path to pick the right folder when titles collide.',
      '2. Before proposing a new category, check EVERY existing name case-insensitively (trim spaces). If your candidate equals any existing name, return that existing id as folderId and set newCategoryName null instead. Never propose a new name that duplicates an existing name.',
      '3. If nothing fits, propose a short new category name (1-3 words, Title Case) as newCategoryName and folderId null. New folders are created top-level. Do not invent when a fit exists.',
      '4. Never return both folderId and newCategoryName. Never return null for both unless the excerpt and title are empty.',
      '5. Keep reason to one short sentence. Confidence is a number 0..1.',
      'Never propose "Bookmarks bar" or "Other bookmarks" (reserved system names).',
      'Respond with JSON only: {"folderId": "id|null", "newCategoryName": "string|null", "reason": "string", "confidence": 0.0}.',
    ].join('\n');
    return this._fetchResponse(instructions, [{ role: 'user', content: user }]).then(
      (data: any) => {
        const parsed = this._parseJson(data);
        let newCategoryName = parsed.newCategoryName || null;
        let reason = String(parsed.reason || 'Muse pick.');
        // Reserved names are never a new category; drop them so capture falls back instead.
        if (newCategoryName && isReservedFolderName(newCategoryName)) {
          reason += ' Reserved name ignored: "' + String(newCategoryName) + '".';
          newCategoryName = null;
        }
        return {
          folderId: parsed.folderId || null,
          newCategoryName: newCategoryName,
          reason: reason,
          confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.7,
          source: 'muse',
        };
      },
    );
  }

  // Chat with the bookmark tree — answers questions and proposes CRUD actions in one JSON reply.
  // Scoped to bucket ("In my Google account" vs "Only on this device" vs both); uses precomputed duplicates as ground truth.
  planChat(input: PlanChatInput): Promise<BookmarkChatPlan> {
    const historyText = (input.history || [])
      .slice(-6)
      .map((t: BookmarkChatTurn) => t.role + ': ' + t.content)
      .join('\n');
    const bucket: AuditBucket = input.bucket || 'all';
    const bucketLabel =
      bucket === 'account'
        ? 'Account (synced) — "In my Google account" only'
        : bucket === 'device'
          ? 'Device (local) — "Only on this device" only'
          : 'All — both buckets ("In my Google account" + "Only on this device")';
    // Build authoritative duplicate summary from normalizeUrl on full scoped tree before truncation.
    const dupInfo = input.duplicateInfo;
    let duplicateBlock = 'No duplicate analysis available.';
    if (dupInfo) {
      if (dupInfo.totalGroups === 0) {
        duplicateBlock = 'Found 0 duplicate URL groups, 0 extra copies. No duplicates.';
      } else {
        const showGroups = dupInfo.groups.slice(0, 30);
        const fmtDate = (ts?: number): string =>
          ts ? new Date(ts).toISOString().slice(0, 10) : '?';
        const groupText = showGroups
          .map((g, idx) => {
            const copies = g.copies
              .map((c, ci) => {
                // Bucket tag disambiguates same-normalized-URL groups in 'all' mode.
                const bTag = c.bucket ? ' [' + c.bucket + ']' : '';
                return `  * ${ci === 0 ? '(KEEP) ' : ''}id=${c.id} "${c.title}" — ${c.url}${bTag} — folder: ${c.folderPath || '(root)'} — added ${fmtDate(c.dateAdded)}`;
              })
              .join('\n');
            const gTag = g.copies[0]?.bucket ? ' [' + g.copies[0].bucket + ']' : '';
            return `${idx + 1}. Normalized: ${g.normalizedUrl}${gTag} (${g.copies.length} copies):\n${copies}`;
          })
          .join('\n');
        duplicateBlock =
          `Found ${dupInfo.totalGroups} duplicate URL group(s), ${dupInfo.totalExtra} extra copy(ies) (keep newest per group). Showing ${showGroups.length} of ${dupInfo.totalGroups} groups:\n` +
          groupText;
        if (dupInfo.totalGroups > 30) duplicateBlock += '\n…(truncated — ask to list more)';
      }
    }
    const user = [
      'Recent chat history (last turns):',
      historyText || '(none)',
      'Current user message: ' + input.userMessage,
      '',
      'Bucket scope: ' + bucketLabel + '.',
      bucket === 'all'
        ? 'You may reference both buckets; ids are unique across buckets. Duplicate checks are per-bucket: a URL or folder name appearing once in each bucket is NOT a duplicate. Do not page outside the provided folders list.'
        : 'Folders, bookmarks, and duplicate counts below are ALREADY filtered to this bucket only. Answer and propose actions only within this bucket; do not invent ids from the other bucket.',
      '',
      'PRECOMPUTED DUPLICATES (source of truth — computed on FULL scoped tree via normalizeUrl; do not recount from sample below). Duplicates are per-bucket only; never compare across buckets:',
      duplicateBlock,
      '',
      'Duplicate rules: normalizeUrl lowercases scheme/host, strips trailing slash, fragment (#...), and tracking params (utm_*, fbclid, gclid, msclkid, mc_cid, mc_eid, igshid), sorts remaining query. Copies are newest-first; first copy is the keeper. Grouping is per-bucket: same URL once in account and once in device is not a duplicate; same folder name in both buckets, or under different parents, is not a duplicate folder — duplicate folders require the same bucket and the same parent. When bucket is all, each [account]/[device] group is independent — keep newest per group within its bucket.',
      'If the user asks about duplicates / same URL / repeated bookmarks / "are there any duplicates?": answer ONLY from the DUPLICATES block, cite totalGroups/totalExtra, list each group normalizedUrl and each copy title + folderPath + date (plus bucket tag when present), name newest to keep. Do not invent ids. For a pure duplicate question leave actions empty. Only emit delete_bookmark ops when user explicitly says "clean/delete/remove duplicates" — then emit deletes for every copy except first (newest) per group, never across buckets.',
      '',
      'Folders (id, title, path, index) sample up to 300: ' +
        JSON.stringify((input.folders || []).slice(0, 300)),
      'Bookmarks (id, title, url, parentId, index, dateAdded) sample up to 300 (NOT full list — never use for duplicate counting): ' +
        JSON.stringify((input.bookmarks || []).slice(0, 300)),
      // index is the item's 0-based rank among siblings in the same parent (folders and bookmarks share one ordering per parent).
      'Ordering: index is the 0-based position among siblings in the same parent folder. To reorder without changing parent, emit move without toFolderId and with index. To move and place at a position, emit both toFolderId and index (0 = first, omit index = append to end). Compute target index from the siblings in the destination folder; indexes shift after each move, so emit sequential moves in final order.',
      'Return JSON only: {"answer": "string", "actions": [...]}',
      'If the user asks a question about bookmarks, answer in "answer" and leave actions empty.',
      'If the user wants a change, put a short confirmation in "answer" and the ordered actions in "actions".',
      'Allowed actions:',
      '{"op":"create_folder","name":"...","clientName":"...","parentId":"..."} — parentRef may point at a just-created folder',
      '{"op":"rename_folder","folderId":"...","newName":"..."}',
      '{"op":"move_folder","folderId":"...","toFolderId":"...","index":0} — toFolderId/toFolderRef optional: omit both to reorder within the current folder;',
      '{"op":"move_bookmark","bookmarkId":"...","toFolderId":"...","index":0} — toFolderId/toFolderRef optional: omit both to reorder within the current folder;',
      '{"op":"rename_bookmark","bookmarkId":"...","newTitle":"...","newUrl":"..."}',
      '{"op":"create_bookmark","title":"...","url":"https://...","toFolderId":"..."}',
      '{"op":"delete_bookmark","bookmarkId":"..."}',
      '{"op":"delete_folder","folderId":"..."}',
      'Use real ids from the lists above. To create a folder and put items in it, emit create_folder first with a clientName, later ops may use toFolderRef equal to that clientName. Never invent ids. Keep actions minimal and reversible. Destructive deletes must be explicit in the user message.',
      'Protected system folders: "Bookmarks bar" and "Other bookmarks". Never move, rename, or delete them, and never create or rename a folder to either name. Moving items INTO them is allowed.',
      'Never emit create_folder or rename_folder with name/newName "Bookmarks bar" or "Other bookmarks" (any casing). If the user asks for either, explain they are reserved and leave actions empty.',
    ].join('\n');
    return this._fetchResponse(
      'You are a bookmark assistant. Answer bookmark questions and propose bookmark CRUD actions. Return strict JSON only.',
      [{ role: 'user', content: user }],
    ).then((data: any) => {
      const parsed = this._parseJson(data);
      const answer = String((parsed && parsed.answer) || '');
      const raw = Array.isArray(parsed && parsed.actions)
        ? (parsed.actions as Array<Record<string, any>>)
        : [];
      const actions: ChatOp[] = [];
      raw.forEach((a) => {
        if (!a || !a.op) return;
        if (a.op === 'create_folder' && a.name)
          actions.push({
            op: 'create_folder',
            name: String(a.name),
            clientName: a.clientName ? String(a.clientName) : undefined,
            parentId: a.parentId ? String(a.parentId) : undefined,
          });
        else if (a.op === 'rename_folder' && a.folderId && a.newName)
          actions.push({
            op: 'rename_folder',
            folderId: String(a.folderId),
            newName: String(a.newName),
          });
        else if (a.op === 'move_folder' && a.folderId)
          actions.push({
            op: 'move_folder',
            folderId: String(a.folderId),
            toFolderId: a.toFolderId ? String(a.toFolderId) : undefined,
            toFolderRef: a.toFolderRef ? String(a.toFolderRef) : undefined,
            index: this._parseMoveIndex(a.index),
          });
        else if (a.op === 'move_bookmark' && a.bookmarkId)
          actions.push({
            op: 'move_bookmark',
            bookmarkId: String(a.bookmarkId),
            toFolderId: a.toFolderId ? String(a.toFolderId) : undefined,
            toFolderRef: a.toFolderRef ? String(a.toFolderRef) : undefined,
            index: this._parseMoveIndex(a.index),
          });
        else if (a.op === 'rename_bookmark' && a.bookmarkId)
          actions.push({
            op: 'rename_bookmark',
            bookmarkId: String(a.bookmarkId),
            newTitle: a.newTitle ? String(a.newTitle) : undefined,
            newUrl: a.newUrl ? String(a.newUrl) : undefined,
          });
        else if (a.op === 'create_bookmark' && a.title && a.url)
          actions.push({
            op: 'create_bookmark',
            title: String(a.title),
            url: String(a.url),
            toFolderId: a.toFolderId ? String(a.toFolderId) : undefined,
            toFolderRef: a.toFolderRef ? String(a.toFolderRef) : undefined,
            clientName: a.clientName ? String(a.clientName) : undefined,
          });
        else if (a.op === 'delete_bookmark' && a.bookmarkId)
          actions.push({ op: 'delete_bookmark', bookmarkId: String(a.bookmarkId) });
        else if (a.op === 'delete_folder' && a.folderId)
          actions.push({ op: 'delete_folder', folderId: String(a.folderId) });
      });
      // Preview guard: drop any action that would touch a protected system folder
      // or use a reserved name, even if the model still emitted it. Apply re-checks.
      const protectedIds = new Set(
        (input.folders || []).filter(isProtectedSnapshotFolder).map((f) => f.id),
      );
      const droppedRefs = new Set<string>();
      const guarded = actions.filter((a) => {
        if (a.op === 'create_folder' && isReservedFolderName(a.name)) {
          if (a.clientName) droppedRefs.add(a.clientName);
          return false;
        }
        if (a.op === 'rename_folder') {
          if (protectedIds.has(a.folderId) || isReservedFolderName(a.newName)) return false;
        }
        if ((a.op === 'move_folder' || a.op === 'delete_folder') && protectedIds.has(a.folderId))
          return false;
        const ref = (a as { toFolderRef?: string }).toFolderRef;
        if (ref && droppedRefs.has(ref)) return false;
        return true;
      });
      const note =
        guarded.length !== actions.length
          ? 'Skipped actions involving protected "Bookmarks bar" / "Other bookmarks". '
          : '';
      return {
        answer: note + answer,
        actions: guarded,
        note: note,
        source: 'muse',
      } as BookmarkChatPlan;
    });
  }

  // Minimal ping for the side-panel Test connection button.
  testConnection(): Promise<{ ok: true }> {
    return this._fetchResponse('You are a connection tester. Reply with strict JSON only.', [
      { role: 'user', content: 'Reply {"ok": true}' },
    ]).then(() => {
      return { ok: true };
    });
  }
}

// Shared MuseClient reused across background handlers so the OpenAI SDK is built once.
// The API key lives in storage (async), so it cannot be built at import time;
// rebuild only when key/base/model change (e.g. after SAVE_SETTINGS).
let sharedMuseClient: MuseClient | null = null;
let sharedMuseKey = '';

// Return the shared client for the given config; create it on first use or when config changes.
export function getMuseClient(opts?: MuseClientOptions): MuseClient {
  const apiKey = (opts && opts.apiKey) || '';
  const baseUrl = ((opts && opts.baseUrl) || API_BASE_URL).replace(/\/$/, '');
  const model = (opts && opts.model) || MUSE_MODEL;
  const key = JSON.stringify([apiKey, baseUrl, model]);
  if (sharedMuseClient && sharedMuseKey === key) return sharedMuseClient;
  sharedMuseClient = new MuseClient({ apiKey: apiKey, baseUrl: baseUrl, model: model });
  sharedMuseKey = key;
  return sharedMuseClient;
}
