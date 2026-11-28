// Background organize flow: apply a previewed plan of create/rename/move ops in order.
import { getOrCreateFolder } from './bookmarks';

// Apply a previewed organize plan in order; clientName lets later moves target new folders.
export function applyOrganizePlan(plan: OrganizePlan): Promise<{ applied: number }> {
  const createdByClient: Record<string, string> = {};
  const ops: OrganizeOp[] = ((plan && plan.operations) || []).filter((o: OrganizeOp) => {
    return o && (o.op === 'create_folder' || o.op === 'rename_folder' || o.op === 'move_bookmark');
  });
  let chain: Promise<unknown> = Promise.resolve();
  ops.forEach((op: OrganizeOp) => {
    chain = chain.then((): Promise<unknown> | null => {
      if (op.op === 'create_folder') {
        return getOrCreateFolder(op.name, []).then((id: string) => {
          createdByClient[op.clientName || op.name] = id;
          return id;
        });
      }
      if (op.op === 'rename_folder') {
        return new Promise<void>((resolve, reject) => {
          chrome.bookmarks.update(op.folderId, { title: op.newName }, () => {
            if (chrome.runtime.lastError)
              return reject(new Error(chrome.runtime.lastError.message));
            resolve();
          });
        });
      }
      const toId = op.toFolderId || (op.toFolderRef ? createdByClient[op.toFolderRef] : null);
      if (!toId) return null;
      return new Promise<void>((resolve) => {
        chrome.bookmarks.move(op.bookmarkId, { parentId: toId }, () => {
          resolve();
        });
      });
    });
  });
  return chain.then(() => {
    return { applied: ops.length };
  });
}
