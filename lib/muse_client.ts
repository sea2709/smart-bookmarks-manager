// Muse Ember cloud client (OpenAI Responses API, via the OpenAI SDK).
// Configured from local storage; throws on missing config/unreachable so the
// background can fall back to rule-based placement.
import { OpenAI } from 'openai';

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

  // Fill the user-editable classifier template with title/url/excerpt/categories.
  buildClassifyUser(template: string, input: ClassifyInput): string {
    const categories = (input.categories || []).map((c: Category) => {
      return { id: c.id, name: c.title };
    });
    const text = template
      .split('{{title}}')
      .join(input.title || '')
      .split('{{url}}')
      .join(input.url || '')
      .split('{{excerpt}}')
      .join((input.excerpt || '').slice(0, 3000))
      .split('{{categories}}')
      .join(JSON.stringify(categories));
    return text;
  }

  // Ask Muse to pick an existing folder or propose a new category name.
  classify(input: ClassifyInput, classifierPrompt: string): Promise<ClassifyResult> {
    const user = this.buildClassifyUser(classifierPrompt, input);
    return this._fetchResponse(
      'You are a bookmark classifier. Classify bookmarks and return strict JSON only.',
      [{ role: 'user', content: user }],
    ).then((data: any) => {
      const parsed = this._parseJson(data);
      return {
        folderId: parsed.folderId || null,
        newCategoryName: parsed.newCategoryName || null,
        reason: String(parsed.reason || 'Muse pick.'),
        confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.7,
        source: 'muse',
      };
    });
  }

  // Ask Muse for a bulk organize plan (create/rename/move ops) from a user prompt.
  planOrganize(input: PlanOrganizeInput): Promise<OrganizePlan> {
    const user = [
      'User organize prompt: ' + input.userPrompt,
      'Existing categories (one level): ' +
        JSON.stringify(
          (input.categories || []).map((c: Category) => {
            return { id: c.id, name: c.title };
          }),
        ),
      'Bookmarks (sample up to 200): ' + JSON.stringify(input.bookmarks || []),
      'Return JSON only: {"operations":[...]}',
      'Ops: {"op":"create_folder","name":"..."}, {"op":"rename_folder","folderId":"...","newName":"..."}, {"op":"move_bookmark","bookmarkId":"...","toFolderId":"..."}',
      'Use existing ids where possible. To create a folder and move items into it, emit create_folder with a clientName, later ops may reference that clientName as toFolderRef. Keep moves minimal and reversible.',
    ].join('\n');
    return this._fetchResponse(
      'You are a bookmark organizer. Plan bookmark organize operations and return strict JSON only.',
      [{ role: 'user', content: user }],
    ).then((data: any) => {
      const parsed = this._parseJson(data);
      const ops = Array.isArray(parsed.operations) ? (parsed.operations as OrganizeOp[]) : [];
      return { operations: ops, note: parsed.note || '', source: 'muse' };
    });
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
              .map(
                (c, ci) =>
                  `  * ${ci === 0 ? '(KEEP) ' : ''}id=${c.id} "${c.title}" — ${c.url} — folder: ${c.folderPath || '(root)'} — added ${fmtDate(c.dateAdded)}`,
              )
              .join('\n');
            return `${idx + 1}. Normalized: ${g.normalizedUrl} (${g.copies.length} copies):\n${copies}`;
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
        ? 'You may reference both buckets; ids are unique across buckets but paths are prefixed by bucket implicitly via folder path. Do not page outside the provided folders list.'
        : 'Folders, bookmarks, and duplicate counts below are ALREADY filtered to this bucket only. Answer and propose actions only within this bucket; do not invent ids from the other bucket.',
      '',
      'PRECOMPUTED DUPLICATES (source of truth — computed on FULL scoped tree via normalizeUrl; do not recount from sample below):',
      duplicateBlock,
      '',
      'Duplicate rules: normalizeUrl lowercases scheme/host, strips trailing slash, fragment (#...), and tracking params (utm_*, fbclid, gclid, msclkid, mc_cid, mc_eid, igshid), sorts remaining query. Copies are newest-first; first copy is the keeper.',
      'If the user asks about duplicates / same URL / repeated bookmarks / "are there any duplicates?": answer ONLY from the DUPLICATES block, cite totalGroups/totalExtra, list each group normalizedUrl and each copy title + folderPath + date, name newest to keep. Do not invent ids. For a pure duplicate question leave actions empty. Only emit delete_bookmark ops when user explicitly says "clean/delete/remove duplicates" — then emit deletes for every copy except first (newest) per group.',
      '',
      'Folders (id, title, path) sample up to 300: ' +
        JSON.stringify((input.folders || []).slice(0, 300)),
      'Bookmarks (id, title, url, parentId, dateAdded) sample up to 300 (NOT full list — never use for duplicate counting): ' +
        JSON.stringify((input.bookmarks || []).slice(0, 300)),
      'Return JSON only: {"answer": "string", "actions": [...]}',
      'If the user asks a question about bookmarks, answer in "answer" and leave actions empty.',
      'If the user wants a change, put a short confirmation in "answer" and the ordered actions in "actions".',
      'Allowed actions:',
      '{"op":"create_folder","name":"...","clientName":"...","parentId":"..."} — parentRef may point at a just-created folder',
      '{"op":"rename_folder","folderId":"...","newName":"..."}',
      '{"op":"move_folder","folderId":"...","toFolderId":"..."}',
      '{"op":"move_bookmark","bookmarkId":"...","toFolderId":"..."}',
      '{"op":"rename_bookmark","bookmarkId":"...","newTitle":"...","newUrl":"..."}',
      '{"op":"create_bookmark","title":"...","url":"https://...","toFolderId":"..."}',
      '{"op":"delete_bookmark","bookmarkId":"..."}',
      '{"op":"delete_folder","folderId":"..."}',
      'Use real ids from the lists above. To create a folder and put items in it, emit create_folder first with a clientName, later ops may use toFolderRef equal to that clientName. Never invent ids. Keep actions minimal and reversible. Destructive deletes must be explicit in the user message.',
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
          });
        else if (a.op === 'move_bookmark' && a.bookmarkId)
          actions.push({
            op: 'move_bookmark',
            bookmarkId: String(a.bookmarkId),
            toFolderId: a.toFolderId ? String(a.toFolderId) : undefined,
            toFolderRef: a.toFolderRef ? String(a.toFolderRef) : undefined,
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
      return { answer: answer, actions: actions, note: '', source: 'muse' } as BookmarkChatPlan;
    });
  }

  // Ask Muse to turn an audit into a concrete, previewable cleanup plan.
  planCleanup(input: CleanupPlanInput): Promise<BookmarkChatPlan> {
    const audit = input.audit as BookmarkAudit;
    const summary = audit
      ? [
          ' Health ' + audit.healthScore + '/100 (' + audit.grade + ')',
          ' Totals ' + JSON.stringify(audit.totals),
          ' Summary ' + audit.summary,
          ' Findings ' +
            JSON.stringify(
              (audit.findings || []).map((f) => ({
                kind: f.kind,
                count: f.count,
                desc: f.description,
                sample: (f.items || []).slice(0, 3),
              })),
            ),
          ' Domains ' + JSON.stringify((audit.domains || []).slice(0, 5)),
        ].join('\n')
      : 'No audit provided.';
    const user = [
      'User note: ' + (input.userNote || '(none)'),
      'Audit summary:' + summary,
      'Folders (id, title, path) sample: ' + JSON.stringify((input.folders || []).slice(0, 80)),
      'Bookmarks sample up to 150: ' + JSON.stringify((input.bookmarks || []).slice(0, 150)),
      'Return JSON only: {"answer": "string", "actions": [...] }',
      'Actions you may emit (ordered, reversible first):',
      '{"op":"create_folder","name":"...","clientName":"...","parentId":"..."}',
      '{"op":"move_bookmark","bookmarkId":"...","toFolderId":"...","toFolderRef":"..."}',
      '{"op":"move_folder","folderId":"...","toFolderId":"..."}',
      '{"op":"rename_folder","folderId":"...","newName":"..."}',
      '{"op":"rename_bookmark","bookmarkId":"...","newTitle":"...","newUrl":"..."}',
      '{"op":"delete_bookmark","bookmarkId":"..."} — only for clear duplicates/broken the user confirmed',
      '{"op":"delete_folder","folderId":"..."} — only for empty or duplicate folders after merging',
      'Rules: prefer dedupe (keep newest), empty-folder delete, duplicate-folder merge (move then delete), tracking clean (newUrl), flatten deep nests. Never invent ids. Keep stale/untitled as suggestions unless userNote says to delete. Write answer as short plan summary for preview.',
    ].join('\n');
    return this._fetchResponse(
      'You are a bookmark housekeeper. Turn an audit into a safe cleanup plan. Return strict JSON only.',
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
          });
        else if (a.op === 'move_bookmark' && a.bookmarkId)
          actions.push({
            op: 'move_bookmark',
            bookmarkId: String(a.bookmarkId),
            toFolderId: a.toFolderId ? String(a.toFolderId) : undefined,
            toFolderRef: a.toFolderRef ? String(a.toFolderRef) : undefined,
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
      return {
        answer: answer || 'Cleanup plan ready — review before applying.',
        actions,
        note: '',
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
