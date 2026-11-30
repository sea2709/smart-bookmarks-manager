// Background chat flow: apply a previewed chat plan of folder/bookmark ops in order.
import {
  createBookmarkNode,
  createFolderNode,
  deleteBookmarkNode,
  deleteFolderNode,
  moveBookmarkNode,
  updateBookmarkNode,
} from './bookmarks';

// Resolve a possibly client-referenced folder id to a real id.
function resolveFolderId(
  op: { toFolderId?: string; toFolderRef?: string },
  createdByClient: Record<string, string>,
): string | undefined {
  const direct = (op.toFolderId as string | undefined) || '';
  if (direct) return direct;
  const ref = (op.toFolderRef as string | undefined) || '';
  if (ref) return createdByClient[ref];
  return undefined;
}

// Apply a previewed chat plan with full folder/bookmark CRUD; collects per-op errors.
export function applyChatPlan(
  plan: BookmarkChatPlan,
): Promise<{ applied: number; errors: string[] }> {
  const createdByClient: Record<string, string> = {};
  const errors: string[] = [];
  let applied = 0;
  const ops = ((plan && plan.actions) || []) as ChatOp[];

  const queue: Array<() => Promise<void>> = ops.map((op) => {
    return async (): Promise<void> => {
      try {
        if (op.op === 'create_folder') {
          const parentId =
            ((op as ChatCreateFolderOp).parentId as string) ||
            resolveFolderId(op as { toFolderRef?: string }, createdByClient);
          const node = await createFolderNode(op.name, parentId || undefined);
          createdByClient[op.clientName || op.name] = node.id;
          applied++;
        } else if (op.op === 'rename_folder') {
          await new Promise<void>((resolve, reject) => {
            chrome.bookmarks.update(op.folderId, { title: op.newName }, () => {
              if (chrome.runtime.lastError)
                return reject(new Error(chrome.runtime.lastError.message));
              resolve();
            });
          });
          applied++;
        } else if (op.op === 'move_folder') {
          const toId = resolveFolderId(op, createdByClient);
          // No destination means a same-parent reorder; an index is then required.
          if (!toId && op.index === undefined) throw new Error('move_folder missing destination');
          await moveBookmarkNode(op.folderId, toId, op.index);
          applied++;
        } else if (op.op === 'move_bookmark') {
          const toId = resolveFolderId(op, createdByClient);
          // No destination means a same-parent reorder; an index is then required.
          if (!toId && op.index === undefined) throw new Error('move_bookmark missing destination');
          await moveBookmarkNode(op.bookmarkId, toId, op.index);
          applied++;
        } else if (op.op === 'rename_bookmark') {
          const patch: { title?: string; url?: string } = {};
          if (op.newTitle) patch.title = op.newTitle;
          if (op.newUrl) patch.url = op.newUrl;
          if (!patch.title && !patch.url)
            throw new Error('rename_bookmark needs newTitle or newUrl');
          await updateBookmarkNode(op.bookmarkId, patch);
          applied++;
        } else if (op.op === 'create_bookmark') {
          const toId = resolveFolderId(op, createdByClient);
          const node = await createBookmarkNode(op.title, op.url, toId || undefined);
          createdByClient[op.clientName || op.title] = node.id;
          applied++;
        } else if (op.op === 'delete_bookmark') {
          await deleteBookmarkNode(op.bookmarkId);
          applied++;
        } else if (op.op === 'delete_folder') {
          await deleteFolderNode(op.folderId);
          applied++;
        }
      } catch (e) {
        errors.push((e as Error).message);
      }
    };
  });

  let chain: Promise<void> = Promise.resolve();
  queue.forEach((fn) => {
    chain = chain.then(fn);
  });
  return chain.then(() => ({ applied, errors }));
}
