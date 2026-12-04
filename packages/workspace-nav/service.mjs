import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function registerModule(bus, ctx) {
  const importCoreLib = name => import(pathToFileURL(join(ctx.pluginRoot, 'lib', name)).href);
  const [
    { createPriorityStore },
    { isValidConversationId, searchTranscripts },
    { readGitFileDiff, readGitStatus },
    { createWorkspaceExplorer },
    { readDatabase },
    { copyLocalFile, openInExternalEditor, openLocalFile, readLocalFileForAttach, resolveVerifiedLocalFilePath },
    { resolveRemotePosixPath }
  ] = await Promise.all([
    importCoreLib('priority.mjs'),
    importCoreLib('transcript-search.mjs'),
    importCoreLib('git-status.mjs'),
    importCoreLib('workspace-explorer.mjs'),
    importCoreLib('database.mjs'),
    importCoreLib('launcher.mjs'),
    importCoreLib('ssh-remote.mjs')
  ]);

  const priorityScopeFor = sshHost => sshHost ? `ssh:${sshHost}` : 'local';
  const priority = createPriorityStore(ctx.dataDir);
  const explorer = createWorkspaceExplorer({ dataDir: ctx.dataDir, appDir: ctx.appDir });
  // In an SSH window the tree reads the server's disk through the remote worker; URIs there are the server's own paths.
  const remoteUri = uri => (typeof uri === 'string' && uri.trim() && !/^file:\/\//i.test(uri.trim()) ? resolveRemotePosixPath(uri) : uri);
  const remoteWorkspace = (sshHost, op, args) => ctx.remote.workspace(sshHost, op, args);

  bus.on('priority.initialState', 'workspace-nav', (_cur, { sshHost }) =>
    priority.get(priorityScopeFor(sshHost))
  );

  bus.registerRpc('workspace-nav', 'priority.get', async (_request, rpcCtx) => {
    const sshHost = await rpcCtx.resolveHost();
    return priority.get(priorityScopeFor(sshHost));
  });

  bus.registerRpc('workspace-nav', 'priority.save', async (request, rpcCtx) => {
    const sshHost = await rpcCtx.resolveHost();
    return priority.save(priorityScopeFor(sshHost), { open: request.open, entries: request.entries });
  });

  bus.registerRpc('workspace-nav', 'sessions.search', async (request, rpcCtx) => {
    if (!ctx.settings.get().sessionSearch) throw new Error('会话搜索已关闭');
    const sshHost = await rpcCtx.resolveHost();
    const searchParams = {
      query: typeof request.query === 'string' ? request.query : '',
      scope: request.scope,
      conversationIds: Array.isArray(request.conversationIds) ? request.conversationIds : undefined,
      excludeIds: Array.isArray(request.excludeIds) ? request.excludeIds : undefined,
      maxResults: request.maxResults
    };
    return sshHost
      ? ctx.remote.search(sshHost, searchParams)
      : searchTranscripts(searchParams.query, searchParams);
  });

  bus.registerRpc('workspace-nav', 'file.open', async (request, rpcCtx) => {
    if (!ctx.settings.get().fileContextMenu && request.source !== 'file-tree') throw new Error('文件右键菜单已关闭');
    if (await rpcCtx.resolveHost()) throw new Error('SSH 远端文件暂不支持在本地直接打开，请使用“复制路径”');
    return openLocalFile(request.uri, { action: 'open' });
  });

  bus.registerRpc('workspace-nav', 'file.openEditor', async (request, rpcCtx) => {
    const current = ctx.settings.get();
    if (!current.fileContextMenu && request.source !== 'git' && request.source !== 'file-tree') throw new Error('文件右键菜单已关闭');
    if (await rpcCtx.resolveHost()) throw new Error('SSH 远端文件暂不支持在本地编辑器直接打开，请使用“复制路径”');
    return openInExternalEditor(request.uri, {
      preferred: current.externalEditor || 'auto',
      line: request.line ?? null,
      column: request.column ?? null
    });
  });

  bus.registerRpc('workspace-nav', 'file.reveal', async (request, rpcCtx) => {
    if (!ctx.settings.get().fileContextMenu) throw new Error('文件右键菜单已关闭');
    if (await rpcCtx.resolveHost()) throw new Error('SSH 远端文件暂不支持在本地直接打开，请使用“复制路径”');
    return openLocalFile(request.uri, { action: 'reveal' });
  });

  bus.registerRpc('workspace-nav', 'file.copy', async (request, rpcCtx) => {
    if (!ctx.settings.get().fileContextMenu) throw new Error('文件右键菜单已关闭');
    if (await rpcCtx.resolveHost()) throw new Error('SSH 远端文件暂不支持在本地直接打开，请使用“复制路径”');
    return copyLocalFile(request.uri);
  });

  bus.registerRpc('workspace-nav', 'file.path', async (request, rpcCtx) => {
    if (!ctx.settings.get().fileContextMenu) throw new Error('文件右键菜单已关闭');
    const sshHost = await rpcCtx.resolveHost();
    return { ok: true, path: sshHost ? resolveRemotePosixPath(request.uri) : await resolveVerifiedLocalFilePath(request.uri) };
  });

  bus.registerRpc('workspace-nav', 'file.download', async (request, rpcCtx) => {
    if (!ctx.settings.get().fileContextMenu && request.source !== 'file-tree') throw new Error('文件右键菜单已关闭');
    const sshHost = await rpcCtx.resolveHost();
    if (!sshHost) throw new Error('只有 SSH 窗口里的服务器文件需要下载');
    return ctx.remote.download(sshHost, resolveRemotePosixPath(request.uri), { isDirectory: Boolean(request.isDirectory) });
  });

  bus.registerRpc('workspace-nav', 'file.attach', async (request, rpcCtx) => {
    if (!ctx.settings.get().fileContextMenu && request.source !== 'git' && request.source !== 'file-tree') throw new Error('文件右键菜单已关闭');
    const sshHost = await rpcCtx.resolveHost();
    if (sshHost) {
      const remotePath = resolveRemotePosixPath(request.uri);
      const cleanUri = String(request.uri || '').trim();
      const name = remotePath.split('/').filter(Boolean).pop() || remotePath;
      return { ok: true, mode: 'mention', kind: request.isDirectory ? 'directory' : 'file', uri: cleanUri, path: remotePath, name, isDirectory: Boolean(request.isDirectory) };
    }
    return readLocalFileForAttach(request.uri);
  });

  function gitWorkspaceUri({ workspaceUri, conversationId }) {
    const uri = typeof workspaceUri === 'string' ? workspaceUri.trim() : '';
    if (uri || !isValidConversationId(conversationId)) return uri;
    return readDatabase(ctx.appDir, conversationId)?.workspaceUri || '';
  }

  bus.registerRpc('workspace-nav', 'git.status', async (request, rpcCtx) => {
    if (!ctx.settings.get().gitStatusPill) return { ok: true, isRepo: false };
    if (await rpcCtx.resolveHost()) return { ok: true, isRepo: false, sshUnsupported: true };
    const wsUri = gitWorkspaceUri(request);
    return wsUri ? readGitStatus(wsUri, { force: request.force === true }) : { ok: true, isRepo: false };
  });

  bus.registerRpc('workspace-nav', 'git.diff', async (request, rpcCtx) => {
    if (!ctx.settings.get().gitStatusPill) throw new Error('Git 状态胶囊已关闭');
    if (await rpcCtx.resolveHost()) throw new Error('SSH 远端窗口暂不支持本地 Git 差异预览');
    const wsUri = gitWorkspaceUri(request);
    return readGitFileDiff(wsUri, request.path, { status: request.status || '' });
  });

  bus.registerRpc('workspace-nav', 'workspace.recent', async (request, rpcCtx) => {
    const sshHost = await rpcCtx.resolveHost();
    if (sshHost) {
      const clientWorkspaces = (Array.isArray(request.clientWorkspaces) ? request.clientWorkspaces : []).slice(0, 30)
        .map(item => ({ ...(item && typeof item === 'object' ? item : {}), uri: remoteUri(item?.uri || item?.path || item) }));
      return { ok: true, sshRemote: true, workspaces: await remoteWorkspace(sshHost, 'recent', { clientWorkspaces }) };
    }
    return { ok: true, workspaces: explorer.recentWorkspaces({ clientWorkspaces: request.clientWorkspaces }) };
  });

  bus.registerRpc('workspace-nav', 'workspace.mount', async (request, rpcCtx) => {
    const sshHost = await rpcCtx.resolveHost();
    if (sshHost) return remoteWorkspace(sshHost, 'mount', remoteUri(request.uri));
    return explorer.mountWorkspace(request.uri);
  });

  bus.registerRpc('workspace-nav', 'workspace.listDir', async (request, rpcCtx) => {
    const sshHost = await rpcCtx.resolveHost();
    if (sshHost) return remoteWorkspace(sshHost, 'listDir', { rootUri: remoteUri(request.rootUri), relPath: request.relPath });
    return explorer.listDir({ rootUri: request.rootUri, relPath: request.relPath });
  });

  bus.registerRpc('workspace-nav', 'workspace.searchFiles', async (request, rpcCtx) => {
    const sshHost = await rpcCtx.resolveHost();
    if (sshHost) return remoteWorkspace(sshHost, 'searchFiles', { rootUri: remoteUri(request.rootUri), query: request.query, limit: request.limit });
    return explorer.searchFiles({ rootUri: request.rootUri, query: request.query, limit: request.limit });
  });

  bus.registerRpc('workspace-nav', 'workspace.readFile', async (request, rpcCtx) => {
    const sshHost = await rpcCtx.resolveHost();
    if (sshHost) return remoteWorkspace(sshHost, 'readFile', { rootUri: remoteUri(request.rootUri), fileUri: remoteUri(request.fileUri) });
    return explorer.readFilePreview({ rootUri: request.rootUri, fileUri: request.fileUri });
  });

  bus.registerRpc('workspace-nav', 'workspace.writeFile', async (request, rpcCtx) => {
    const sshHost = await rpcCtx.resolveHost();
    const edit = { content: request.content, expectedMtimeMs: request.expectedMtimeMs, overwrite: request.overwrite === true };
    if (sshHost) return remoteWorkspace(sshHost, 'writeFile', { rootUri: remoteUri(request.rootUri), fileUri: remoteUri(request.fileUri), ...edit });
    return explorer.writeTextFile({ rootUri: request.rootUri, fileUri: request.fileUri, ...edit });
  });

  bus.registerRpc('workspace-nav', 'workspace.pickFolder', async (_request, rpcCtx) => {
    if (await rpcCtx.resolveHost()) throw new Error('SSH 远端窗口不能打开本机的文件夹选择器，请从最近的工作区里选择');
    return explorer.pickFolder();
  });
}
