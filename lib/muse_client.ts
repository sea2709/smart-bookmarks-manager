// Muse Ember cloud client (OpenAI Responses API, via the OpenAI SDK).
// Configured entirely from local storage; throws on missing
// config/unreachable so the background can fall back to rule-based
// placement. This file is bundled with esbuild (see the build script) into
// a single IIFE that exposes MuseClient on the global for background and
// side-panel contexts.
import { OpenAI } from 'openai';

// Build a client from local-storage settings; missing fields mean fallback, not crash.
class MuseClient {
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

  // Minimal ping for the side-panel Test connection button.
  testConnection(): Promise<{ ok: true }> {
    return this._fetchResponse('You are a connection tester. Reply with strict JSON only.', [
      { role: 'user', content: 'Reply {"ok": true}' },
    ]).then(() => {
      return { ok: true };
    });
  }
}

(globalThis as any).SmartBookmarksMuse = { MuseClient: MuseClient };
