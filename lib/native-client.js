(() => {
  const version='1.4.4';
  const hookNames=globalThis.__agyNativeBindings?.names||{resolve:'sjc',segment:'Yyc',menu:'lHc'};
  if(globalThis.__agyNativeAdapter?.version===version&&globalThis.__agyNativeAdapter.active)return;
  globalThis.__agyNativeAdapter?.dispose?.();
  let disposed=false;
  const fiber = element => element?.[Object.keys(element).find(key => key.startsWith('__reactFiber$'))];
  function providers(element) {
    const result = [];
    for (let node = fiber(element); node; node = node.return) {
      if (node.tag === 10 && node.memoizedProps?.value !== undefined) result.push({ type: node.type, value: node.memoizedProps.value });
    }
    return result;
  }
  function service(source) {
    const entry = providers(source || pageSource()).find(p => typeof p.value?.forkConversation === 'function');
    if (!entry) throw new Error('Antigravity conversation service is unavailable');
    return entry.value;
  }
  function wrap(child, element) {
    return providers(element).reduce((tree, p) => B.createElement(p.type, { value: p.value }, tree), child);
  }
  const pageSource = () => document.querySelector('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]') || document.querySelector('a[href="/customizations"]') || document.querySelector('#root')?.firstElementChild || [...(document.body?.children || [])].find(el => el.id !== 'root' && !el.hasAttribute?.('data-agy-powertools-root') && !el.hasAttribute?.('data-agy-optics-el')) || document.body?.firstElementChild;
  const store = () => providers(pageSource()).map(p=>p.value?.store).find(s=>s?.getState&&s?.dispatch);
  const router = () => providers(pageSource()).map(p=>p.value).find(v=>typeof v?.navigate==='function'&&typeof v?.buildRouteTree==='function');
  const overview = () => providers(pageSource()).map(p=>p.value).find(v=>v?.cascadeId&&typeof v.togglePanel==='function'&&typeof v.setOverlayOpen==='function');
  const authService = () => providers(pageSource()).find(p=>p.value?.core?.authService)?.value?.core?.authService || null;
  const commandsService = () => providers(pageSource()).find(p=>p.value?.core?.commandsService)?.value?.core?.commandsService || null;
  function canToggleAuxPane() {
    const cmd=commandsService();
    if(!cmd||typeof cmd.executeCommand!=='function')return false;
    return typeof cmd.hasHandler==='function'?Boolean(cmd.hasHandler('toggleAuxPane')):true;
  }
  function toggleAuxPane() {
    const cmd=commandsService();
    if(!cmd||typeof cmd.executeCommand!=='function')return false;
    if(typeof cmd.hasHandler==='function'&&!cmd.hasHandler('toggleAuxPane'))return false;
    cmd.executeCommand('toggleAuxPane');
    return true;
  }
  function capabilities() {
    const p=providers(pageSource()),s=store()?.getState(),context=p.find(p=>p.value?.cascadeContext)?.value;
    const model=context?.cascadeContext?.state?.selectedModel;
    return {email:s?.userStatus?.email||'',name:s?.userStatus?.name||'',avatarUrl:s?.userStatus?.profilePictureUrl||'',subscription:globalThis.__agyDashboard?.subscriptionIdentity(s?.userStatus?.userTier),plan:s?.userStatus?.userTier?.name||'',planId:s?.userStatus?.userTier?.id||'',models:s?.userStatus?.cascadeModelConfigData?.clientModelConfigs?.map(m=>({label:m.label,modelId:m.modelId}))||[],model:model?.label||'',contextOptions:model?.contextWindowOptions||[],
      contextSelectionEnabled:!!p.find(p=>p.value?.getCache&&p.value?.featureNames)?.value.get('contextWindowSelector')?.enabled};
  }
  // Only an https sign-in link is ever surfaced to the UI.
  const loginAuthUrl = snap => typeof snap?.authUrl === 'string' && /^https:\/\//i.test(snap.authUrl.trim()) ? snap.authUrl.trim() : '';
  function loginUrl() {
    try { return loginAuthUrl(authService()?.getLoginSessionSnapshot?.()); } catch { return ''; }
  }
  function onLoginUrlChange(cb) {
    try {
      const sub = authService()?.onDidChangeLoginSession?.(snap => cb(loginAuthUrl(snap)));
      return () => { try { typeof sub === 'function' ? sub() : sub?.dispose?.(); } catch {} };
    } catch { return () => {}; }
  }
  async function cancelAccountLogin() {
    try { await authService()?.cancelLogin?.(); return true; } catch { return false; }
  }
  async function startAccountLogin() {
    const auth=authService();
    if(!auth||typeof auth.loginWithRedirect!=='function')throw new Error('当前客户端不支持发起登录');
    await auth.loginWithRedirect({});
    await auth.refreshUserStatus?.().catch(()=>{});
    await auth.checkCurrentAuthStatus?.().catch(()=>{});
    const cap=capabilities();
    return {ok:true,email:cap.email,name:cap.name};
  }
  function executionState(conversationId) {
    if(!conversationId)return null;
    const inputs=typeof document?.querySelectorAll==='function'?[...document.querySelectorAll('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]')]:[];
    let state=null;
    for(const el of inputs){
      const candidate=providers(el).find(p=>p.value?.cascadeContext)?.value?.cascadeContext?.state?.agentStateProvider?.getState?.();
      if(candidate?.conversationId===conversationId){state=candidate;break;}
    }
    if(!state){
      const fallback=providers(pageSource()).find(p=>p.value?.cascadeContext)?.value?.cascadeContext?.state?.agentStateProvider?.getState?.();
      if(fallback?.conversationId===conversationId)state=fallback;
    }
    const turnStartStepIndex=state?.turns?.at(-1)?.startStepIndex;
    if(!state||!Number.isInteger(turnStartStepIndex))return null;
    let live=null,isSystemTurn=false,userTurnStartStepIndex=null,lastStepIndex=null;
    try{
      const slice=state?.trajectorySlice;
      const steps=Array.isArray(slice?.stepsInSlice)?slice.stepsInSlice:null;
      if(steps&&steps.length){
        const baseIdx=Number(slice?.stepsSlice?.startIndex||0);
        lastStepIndex=baseIdx+steps.length-1;
        const startStep=steps[turnStartStepIndex-baseIdx]||null;
        const startCase=String(startStep?.step?.case||'');
        if(startCase&&startCase!=='userInput')isSystemTurn=true;
        if(startCase==='userInput'){
          userTurnStartStepIndex=turnStartStepIndex;
        }else if(Array.isArray(state?.turns)){
          for(let i=state.turns.length-1;i>=0;i--){
            const idx=state.turns[i]?.startStepIndex;
            if(!Number.isInteger(idx))continue;
            const st=steps[idx-baseIdx];
            if(!st)break;
            if(st?.step?.case==='userInput'){userTurnStartStepIndex=idx;break;}
          }
        }
        const turnTail=steps.filter((_,idx)=>baseIdx+idx>=turnStartStepIndex);
        const last=turnTail.at(-1)||null;
        if(last){
          const inFlightStep=turnTail.some(s=>s?.status===1||s?.status===2||s?.status===8||s?.status===9||s?.status===11);
          const waiting=turnTail.some(s=>s?.status===9);
          const lastCase=String(last?.step?.case||'');
          const lastStatus=Number(last?.status||0);
          const val=last?.step?.value||{};
          const toolCalls=Array.isArray(val.toolCalls)?val.toolCalls:[];
          const toolName=String(last?.metadata?.toolCall?.name||toolCalls.at(-1)?.name||'').trim();
          const errObj=lastCase==='errorMessage'?(val.error||val):null;
          const errorText=errObj?String(errObj.userErrorMessage||errObj.shortError||errObj.message||'').trim().slice(0,180):'';
          const gens=Array.isArray(slice?.generatorMetadatasInSlice)?slice.generatorMetadatasInSlice:[];
          const lastGen=gens.at(-1);
          const genError=lastGen?.error?String(lastGen.error).trim().slice(0,180):'';
          live={
            waiting,
            inFlightStep,
            lastCase,
            lastStatus,
            hasThinking:Boolean(typeof val.thinking==='string'&&val.thinking.trim()),
            hasResponse:Boolean(typeof val.response==='string'&&val.response.trim()),
            toolCallCount:toolCalls.length,
            toolName,
            errorText,
            genError
          };
        }
      }
    }catch{}
    const summary=store()?.getState?.()?.trajectorySummaries?.summaries?.[conversationId];
    const notFullyIdle=Boolean(summary?.notFullyIdle);
    const backgroundTaskCount=Number(summary?.backgroundTaskCount)||0;
    const waitingStepsCount=Array.isArray(summary?.waitingSteps)?summary.waitingSteps.length:0;
    const hasRunningSubagents=Boolean(summary?.hasRunningSubagents);
    const activeSubagents=subagents(conversationId)
      .filter(s=>s.status==='running'||s.status==='stopping')
      .map(s=>({title:s.title,status:s.status}));
    return {
      conversationId,status:state.status,turnStartStepIndex,terminationReason:state.executorMetadata?.terminationReason,
      ...(Number.isInteger(lastStepIndex)?{lastStepIndex}:{}),
      ...(isSystemTurn?{isSystemTurn:true}:{}),
      ...(Number.isInteger(userTurnStartStepIndex)&&userTurnStartStepIndex!==turnStartStepIndex?{userTurnStartStepIndex}:{}),
      ...(notFullyIdle?{notFullyIdle:true}:{}),
      ...(backgroundTaskCount>0?{backgroundTaskCount}:{}),
      ...(waitingStepsCount>0?{waitingStepsCount}:{}),
      ...(hasRunningSubagents?{hasRunningSubagents:true}:{}),
      ...(activeSubagents.length?{activeSubagents}:{}),
      ...(live?{live}:{})
    };
  }
  function viewedCascadeIds(activeId='') {
    const ids=new Set();
    if(activeId)for(const part of String(activeId).split(',')){const clean=part.trim();if(clean)ids.add(clean);}
    const s=store()?.getState?.();
    const summaries=s?.trajectorySummaries?.summaries;
    const root=s?.multiConvoLayout?.rootNode;
    if(root?.type==='split'&&Array.isArray(root.children)){
      const leaves=[],walk=n=>{if(!n)return;if(n.type==='pane'&&n.cascadeId)leaves.push(n.cascadeId);else if(Array.isArray(n.children))n.children.forEach(walk);};
      walk(root);
      if(!ids.size||leaves.some(cid=>ids.has(cid)))for(const cid of leaves)ids.add(cid);
    }else if(root?.type==='pane'&&root.cascadeId&&(!ids.size||summaries?.[root.cascadeId]?.trajectoryType===22)){
      ids.add(root.cascadeId);
    }
    for(const pid of [...ids]){
      const scopeKey=`cascadeId:${pid}`;
      if(s?.auxPane?.openByScope?.[scopeKey]===false)continue;
      const view=s?.sidePanelV2?.viewsByTreeKey?.[scopeKey];
      const tabs=Array.isArray(view?.tabs)?view.tabs:[];
      const sqTab=(view?.activeTabId&&tabs.find(t=>t?.id===view.activeTabId))||(tabs.length===1?tabs[0]:null);
      const sqId=sqTab?.content?.sideQuestionView?.cascadeId;
      if(sqId)ids.add(sqId);
    }
    return ids;
  }
  function unreadCount(activeId='',focused=true) {
    const s=store()?.getState?.();
    const summaries=s?.trajectorySummaries?.summaries;
    if(!summaries||typeof summaries!=='object')return 0;
    const localViewed=s?.conversation?.localLastViewedTimes||{};
    const viewedIds=focused?viewedCascadeIds(activeId):new Set();
    let count=0;
    for(const [id,summary] of Object.entries(summaries)){
      if(!summary||summary.annotations?.archived||summary.notFullyIdle)continue;
      if(summary.parentConversationId||Number(summary.nestingDepth||0)>0)continue;
      if(summary.annotations?.markedAsUnread){count++;continue;}
      if(viewedIds.has(id))continue;
      const modified=Number(summary.lastModifiedTime?.seconds||0);
      const viewed=Math.max(Number(summary.annotations?.lastUserViewTime?.seconds||0),Number(localViewed[id]||0));
      if(modified>0&&viewed>0&&modified>viewed)count++;
    }
    return count;
  }
  function extractWorkspaceUriFromSummary(summary) {
    const meta=summary?.trajectoryMetadata||summary||{};
    const ws=Array.isArray(meta.workspaces)?meta.workspaces[0]:null;
    const candidates=[
      ws?.workspaceFolderAbsoluteUri,
      ws?.gitRootAbsoluteUri,
      ws?.absoluteUri,
      meta.workspaceFolderAbsoluteUri,
      meta.cwdUri,
      meta.workingDirectoryUri,
      summary?.workspaceFolderAbsoluteUri
    ];
    for(const item of candidates){
      if(typeof item==='string'&&item.trim().startsWith('file://'))return item.trim();
    }
    return '';
  }
  function workspaceNameFromUri(uri) {
    if(!uri)return '';
    try{
      const clean=decodeURIComponent(String(uri).split('#')[0].split('?')[0]).replace(/[\\/]+$/,'');
      const seg=clean.split(/[\\/]/).filter(Boolean).pop()||'';
      return seg;
    }catch{return '';}
  }
  function workspaceUri(conversationId='',source=null) {
    const s=store()?.getState?.();
    if(conversationId){
      const fromSummary=extractWorkspaceUriFromSummary(s?.trajectorySummaries?.summaries?.[conversationId]);
      if(fromSummary)return fromSummary;
    }else if(typeof location!=='undefined'&&location.search){
      try{
        const projectId=new URLSearchParams(location.search).get('project')?.trim()||'';
        const summaries=projectId&&projectId!=='outside-of-project'?s?.trajectorySummaries?.summaries:null;
        if(summaries&&typeof summaries==='object'){
          let bestUri='',bestSec=-1;
          for(const summary of Object.values(summaries)){
            if(!summary)continue;
            const pid=String(summary.trajectoryMetadata?.projectId||summary.projectId||'').trim();
            if(pid!==projectId)continue;
            const uri=extractWorkspaceUriFromSummary(summary);
            if(!uri)continue;
            const sec=Number(summary.lastModifiedTime?.seconds||summary.trajectoryMetadata?.createdAt?.seconds||summary.createdTime?.seconds||0);
            if(sec>bestSec){bestSec=sec;bestUri=uri;}
          }
          if(bestUri)return bestUri;
        }
      }catch{}
    }
    const list=providers(source||pageSource());
    for(const entry of list){
      const st=entry?.value?.cascadeContext?.state||entry?.value;
      const fromCtx=extractWorkspaceUriFromSummary(st);
      if(fromCtx)return fromCtx;
    }
    return '';
  }
  function conversationDirectory(activeId='',focused=true) {
    if(btwSubtreeEnabled)hydrateBtwSummaries();
    const s=store()?.getState?.();
    const summaries=s?.trajectorySummaries?.summaries;
    if(!summaries||typeof summaries!=='object')return {projects:[],byId:{},subagentIds:[],running:[],unread:[]};
    const localViewed=s?.conversation?.localLastViewedTimes||{};
    const viewedIds=focused?viewedCascadeIds(activeId):new Set();
    const storeProjects=s?.projects?.projects||s?.workspaces?.workspaces||{};
    const byId={},subagentIds=[],running=[],unread=[];
    const projectBuckets=new Map();
    for(const [id,summary] of Object.entries(summaries)){
      if(!summary)continue;
      const meta=summary.trajectoryMetadata||{};
      const isSubagent=Boolean(summary.parentConversationId||meta.parentConversationId||Number(summary.nestingDepth||meta.nestingDepth||0)>0);
      if(isSubagent){subagentIds.push(id);continue;}
      const archived=Boolean(summary.annotations?.archived);
      const title=String(summary.annotations?.title||summary.summary||'').trim();
      const workspaceUri=extractWorkspaceUriFromSummary(summary);
      const projectId=String(meta.projectId||summary.projectId||'').trim();
      const rawProj=projectId?storeProjects?.[projectId]:null;
      const projectName=String(rawProj?.name||rawProj?.title||workspaceNameFromUri(workspaceUri)||'').trim();
      const modifiedSec=Number(summary.lastModifiedTime?.seconds||meta.createdAt?.seconds||summary.createdTime?.seconds||0);
      const updatedAtMs=modifiedSec>0?modifiedSec*1000:0;
      const isRunning=Boolean(!summary.killed&&(summary.notFullyIdle||summary.status===2||summary.status===4));
      const viewedSec=Math.max(Number(summary.annotations?.lastUserViewTime?.seconds||0),Number(localViewed[id]||0));
      const isViewing=viewedIds.has(id);
      const isUnread=Boolean(!archived&&!isRunning&&(summary.annotations?.markedAsUnread||(!isViewing&&modifiedSec>0&&viewedSec>0&&modifiedSec>viewedSec)));
      const record={id,title,projectId,projectName,workspaceUri,archived,running:isRunning,unread:isUnread,viewing:isViewing,updatedAtMs};
      byId[id]=record;
      if(!archived&&isRunning)running.push(record);
      else if(!archived&&isUnread)unread.push(record);
      const pKey=projectId||(projectName?`name:${projectName}`:'');
      if(pKey&&projectName){
        let bucket=projectBuckets.get(pKey);
        if(!bucket){bucket={id:pKey,projectId,label:projectName,conversationIds:[],updatedAtMs:0};projectBuckets.set(pKey,bucket);}
        bucket.conversationIds.push(id);
        if(updatedAtMs>bucket.updatedAtMs)bucket.updatedAtMs=updatedAtMs;
      }
    }
    running.sort((a,b)=>(b.updatedAtMs-a.updatedAtMs)||a.id.localeCompare(b.id));
    unread.sort((a,b)=>(b.updatedAtMs-a.updatedAtMs)||a.id.localeCompare(b.id));
    const projects=[...projectBuckets.values()].sort((a,b)=>(b.updatedAtMs-a.updatedAtMs)||a.label.localeCompare(b.label));
    return {projects,byId,subagentIds,running,unread};
  }
  function subagents(conversationId='') {
    if(!conversationId)return [];
    const summaries=store()?.getState?.()?.trajectorySummaries?.summaries;
    if(!summaries||typeof summaries!=='object')return [];
    const byId=new Map(Object.entries(summaries));
    const belongs=id=>{
      let cur=id;
      for(let depth=0;depth<8&&cur;depth++){
        const item=byId.get(cur);
        const meta=item?.trajectoryMetadata;
        const parent=meta?.parentConversationId||item?.parentConversationId||'';
        const root=meta?.rootConversationId||'';
        if(parent===conversationId||root===conversationId)return true;
        if(!parent||parent===cur)break;
        cur=parent;
      }
      return false;
    };
    const out=[];
    for(const [id,entry] of byId){
      if(!entry||id===conversationId||!belongs(id))continue;
      const meta=entry.trajectoryMetadata||{};
      const spec=meta.subagentSpec||{};
      const createdSec=Number(meta.createdAt?.seconds||entry.createdTime?.seconds||0);
      const modifiedSec=Number(entry.lastModifiedTime?.seconds||0);
      const status=entry.killed?'killed':(entry.status===2||entry.status===4)?'running':entry.status===3?'stopping':'done';
      out.push({
        id,
        parentId:meta.parentConversationId||entry.parentConversationId||'',
        depth:Number(meta.nestingDepth||entry.nestingDepth||1),
        typeName:String(spec.typeName||'').trim(),
        role:String(spec.role||'').trim(),
        title:String(spec.role||entry.summary||spec.typeName||'Subagent').trim(),
        status,
        stepCount:Number(entry.stepCount||0),
        createdAtMs:createdSec>0?createdSec*1000:null,
        lastModifiedAtMs:modifiedSec>0?modifiedSec*1000:null
      });
    }
    return out.sort((a,b)=>(a.depth-b.depth)||((a.createdAtMs||0)-(b.createdAtMs||0))||a.id.localeCompare(b.id));
  }
  function openSubagent(id='') {
    if(!id||typeof document==='undefined')return false;
    for(const node of document.querySelectorAll('[data-testid="subagent-node"][data-cascade-id]')){
      if(node.dataset?.cascadeId===id){node.click();return true;}
    }
    const r=router();
    if(r?.navigate){void r.navigate({to:`/c/${id}`});return true;}
    return false;
  }
  function composerCascadeId(element) {
    for(let n=fiber(element);n;n=n.return){
      const p=n.memoizedProps;
      const id=p?.conversationId||p?.effectiveCascadeId||p?.cascadeId||p?.value?.cascadeId||p?.value?.cascadeContext?.cascadeId||p?.value?.cascadeContext?.state?.conversationId;
      if(typeof id==='string'&&id)return id;
    }
    return '';
  }
  function fileTreeEntry(element) {
    const row=element?.closest?.('[role="treeitem"]');
    if(!row)return null;
    for(let node=fiber(row),depth=0;node&&depth<6;node=node.return,depth++){
      const entry=node.memoizedProps?.entry;
      if(entry&&typeof entry.uri==='string'&&entry.uri.startsWith('file://')){
        return {uri:entry.uri,isDirectory:entry.fileType===2};
      }
    }
    const iconEl=row.querySelector?.('[data-testid="file-tree-node-icon"]');
    if(iconEl){
      for(let node=fiber(iconEl)?.child,depth=0;node&&depth<6;node=node.child,depth++){
        const p=node.memoizedProps;
        if(p&&typeof p.uri==='string'&&p.uri.startsWith('file://')){
          return {uri:p.uri,isDirectory:Boolean(p.isDirectory)};
        }
      }
    }
    return null;
  }
  function findComposer(sourceEl, {exact=false} = {}) {
    const anchors=[];
    const scopedView=sourceEl?.closest?.('[data-testid="conversation-view"]');
    const scopedInput=scopedView?.querySelector?.('[data-testid="agent-input-box"],[aria-label="Message input"],[data-agy-original-aria-label="Message input"]');
    if(scopedInput)anchors.push(scopedInput);
    if(sourceEl)anchors.push(sourceEl);
    const activeEl=typeof document!=='undefined'?document.activeElement:null;
    const activeInput=activeEl?.closest?.('[data-testid="agent-input-box"]');
    if(activeInput)anchors.push(activeInput);
    const mainInput=typeof document!=='undefined'
      ?(document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]')
        ||document.querySelector('[data-testid="agent-input-box"]')
        ||pageSource())
      :null;
    if(mainInput)anchors.push(mainInput);
    for(const anchor of anchors){
      const list=providers(anchor);
      const ibCtx=list.find(p=>p.value?.inputBoxRef&&typeof p.value?.getLexicalEditor==='function')?.value;
      const chatCtx=list.find(p=>p.value?.inputBoxRef?.current)?.value;
      const box=ibCtx?.inputBoxRef?.current||chatCtx?.inputBoxRef?.current;
      const editor=box?.lexicalRef?.current||ibCtx?.getLexicalEditor?.();
      if(exact&&(!editor||(editor.getRootElement?.()||editor._rootElement)!==sourceEl))continue;
      if(box||editor)return {box,editor};
    }
    return null;
  }
  function isNestedComposer(element) {
    if(!element)return false;
    if(element.closest?.('[data-testid*="side-question"],[data-testid*="subagent"]'))return true;
    for(let node=fiber(element);node;node=node.return){
      const p=node.memoizedProps;
      const v=p?.value;
      if(p?.draftSideQuestionParentId||p?.sideQuestionOwnerId||p?.isSubagent===true)return true;
      if(v&&typeof v==='object'&&(v.draftSideQuestionParentId||v.sideQuestionOwnerId||v.isSubagent===true))return true;
    }
    return false;
  }
  function buildPlainLexicalJson(text='') {
    const val=String(text||'');
    return JSON.stringify({
      root:{
        children:[{
          children:val?[{detail:0,format:0,mode:'normal',style:'',text:val,type:'text',version:1}]:[],
          direction:null,format:'',indent:0,textFormat:0,textStyle:'paragraph',type:'paragraph',version:1
        }],
        direction:null,format:'',indent:0,type:'root',version:1
      }
    });
  }
  function getComposerText(sourceEl) {
    const target=findComposer(sourceEl);
    const rootEl=target?.editor?._rootElement||sourceEl?.querySelector?.('[contenteditable="true"]')||(sourceEl?.getAttribute?.('contenteditable')==='true'?sourceEl:null);
    if(rootEl&&typeof rootEl.textContent==='string')return rootEl.textContent;
    let out='';
    try{
      const json=target?.editor?.getEditorState?.()?.toJSON?.();
      const walk=node=>{
        if(!node||typeof node!=='object')return;
        if(typeof node.text==='string')out+=node.text;
        if(Array.isArray(node.children))for(const child of node.children)walk(child);
      };
      walk(json?.root);
    }catch{}
    return out;
  }
  function setComposerText(sourceEl, text='') {
    const target=findComposer(sourceEl);
    const editor=target?.editor;
    const val=String(text||'');
    if(editor?.setEditorState&&typeof IJ==='function'){
      try{
        editor.setEditorState(IJ(editor,buildPlainLexicalJson(val)));
        return true;
      }catch{}
    }
    const rootEl=editor?._rootElement||sourceEl?.querySelector?.('[contenteditable="true"]')||(sourceEl?.getAttribute?.('contenteditable')==='true'?sourceEl:null);
    if(rootEl){
      rootEl.textContent=val;
      if(typeof Event==='function'){
        try{rootEl.dispatchEvent(new Event('input',{bubbles:true}));}catch{}
      }
      return true;
    }
    return false;
  }
  function fileMentionScope(node) {
    if (node?.type !== 'contextScopeItemMention' && node?.type !== 'beautifulMention') return null;
    try {
      const raw = JSON.parse(node.data?.data || '');
      for (const kind of ['file', 'directory']) {
        const value = raw?.scopeItem?.case === kind ? raw.scopeItem.value : raw?.[kind];
        if (typeof value?.absoluteUri === 'string') return { scopeItem: { case: kind, value } };
      }
    } catch {}
    return null;
  }
  function countFileMentions(editor, kind, uri) {
    const root = editor.getEditorState?.()?.toJSON?.()?.root;
    if (!root) throw new Error('无法确认输入框中的文件引用');
    const count = node => {
      const item = fileMentionScope(node)?.scopeItem;
      return Number(item?.case === kind && item.value.absoluteUri === uri)
        + (node.children || []).reduce((sum, child) => sum + count(child), 0);
    };
    return count(root);
  }
  async function attachFileToComposer(fileInfo, sourceEl, { exact = false } = {}) {
    if(!fileInfo||typeof fileInfo!=='object')throw new Error('文件信息无效');
    const target=findComposer(sourceEl,{exact});
    if(!target||(!target.box&&!target.editor))throw new Error('未找到可用的会话输入框');
    const {box,editor}=target;
    if(fileInfo.mode==='media'&&(fileInfo.file||fileInfo.base64)&&typeof box?.attachFiles==='function'&&typeof File==='function'){
      let file=fileInfo.file;
      if(!file){
        const raw=atob(fileInfo.base64);
        const bytes=new Uint8Array(raw.length);
        for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
        file=new File([bytes],fileInfo.name||'attachment',{type:fileInfo.mimeType||'application/octet-stream'});
      }
      const result=await box.attachFiles([file]);
      if(result===false||result?.ok===false)throw new Error('文件附件未添加');
      editor?.focus?.();
      box.getInputCardElement?.()?.scrollIntoView?.({behavior:'smooth',block:'nearest'});
      return {ok:true,mode:'media',name:fileInfo.name||''};
    }
    const uri=String(fileInfo.uri||'').trim();
    const isDir=Boolean(fileInfo.isDirectory||fileInfo.kind==='directory');
    if(editor&&uri){
      const kind=isDir?'directory':'file';
      const before=countFileMentions(editor,kind,uri);
      if(!isDir&&typeof MUa==='function')await MUa(editor,uri);
      else if(typeof Gy==='function'&&typeof Shd==='function')await Gy(editor,Shd(kind,uri));
      else throw new Error('当前输入框暂不支持直接引用该文件');
      if(countFileMentions(editor,kind,uri)<=before)throw new Error('文件引用未添加');
      try{
        editor.focus?.();
        box?.getInputCardElement?.()?.scrollIntoView?.({behavior:'smooth',block:'nearest'});
      }catch{}
      return {ok:true,mode:'mention',kind,name:fileInfo.name||''};
    }
    throw new Error('当前输入框暂不支持直接引用该文件');
  }
  function buildConversationScopeItem(conversationId, title = '', workspaceUri = '') {
    const bindings = globalThis.__agyNativeBindings;
    const schema = bindings?.commonSchemas?.ContextScopeItemSchema
      || bindings?.ctxSchema
      || I?.ContextScopeItemSchema
      || bindings?.I?.ContextScopeItemSchema;
    if (!schema) return null;
    const oneofs = Array.isArray(schema.oneofs) ? schema.oneofs : Object.values(schema.oneofs || {});
    const scopeOneof = oneofs.find(o => o?.name === 'scopeItem' || o?.localName === 'scopeItem') || oneofs[0];
    const candidateFields = Array.isArray(scopeOneof?.fields) && scopeOneof.fields.length
      ? scopeOneof.fields
      : (Array.isArray(schema.fields) ? schema.fields : []);
    const fieldName = f => String(f?.localName || f?.name || '');
    let convField = candidateFields.find(f =>
      /^(pastConversation|conversation|cascade|trajectory|chat)(Ref|Item|Summary|Context|History)?$/i.test(fieldName(f))
    );
    if (!convField) {
      convField = candidateFields.find(f => {
        const ln = fieldName(f);
        return !/subagent/i.test(ln) && /(conversation|cascade|trajectory)/i.test(ln);
      });
    }
    if (!convField) return null;
    const caseKey = fieldName(convField);
    if (convField.fieldKind === 'message' && convField.message) {
      const subFields = Array.isArray(convField.message.fields) ? convField.message.fields : [];
      const payload = {};
      for (const f of subFields) {
        const ln = fieldName(f);
        if (!ln) continue;
        if (/^(cascade|conversation|trajectory|chat)?id$/i.test(ln)) {
          payload[ln] = conversationId;
        } else if (/^(title|name|summary|label|displayName)$/i.test(ln)) {
          payload[ln] = title || conversationId;
        } else if (/uri$/i.test(ln)) {
          payload[ln] = /workspace/i.test(ln) ? (workspaceUri || '') : `conversation://${conversationId}`;
        } else if (/workspace/i.test(ln) && f.fieldKind === 'scalar') {
          if (workspaceUri) payload[ln] = workspaceUri;
        }
      }
      const subMsg = typeof Wb === 'function' ? Wb(convField.message, payload) : payload;
      return typeof Wb === 'function'
        ? Wb(schema, { scopeItem: { case: caseKey, value: subMsg } })
        : { scopeItem: { case: caseKey, value: subMsg } };
    }
    if (convField.fieldKind === 'scalar') {
      return typeof Wb === 'function'
        ? Wb(schema, { scopeItem: { case: caseKey, value: conversationId } })
        : { scopeItem: { case: caseKey, value: conversationId } };
    }
    return null;
  }
  async function attachConversationToComposer(convoInfo, sourceEl) {
    const id = String(convoInfo?.id || '').trim();
    if (!id) throw new Error('会话 ID 无效');
    const dirEntry = conversationDirectory()?.byId?.[id] || null;
    const summary = store()?.getState?.()?.trajectorySummaries?.summaries?.[id] || null;
    const title = String(
      convoInfo?.title ||
      dirEntry?.title ||
      summary?.annotations?.title ||
      summary?.summary ||
      ''
    ).trim();
    const workspaceUri = String(
      convoInfo?.workspaceUri ||
      dirEntry?.workspaceUri ||
      extractWorkspaceUriFromSummary(summary) ||
      ''
    ).trim();
    const anchor = sourceEl?.querySelector?.('[data-testid="agent-input-box"],[contenteditable="true"]') || sourceEl;
    const target = findComposer(anchor) || findComposer(sourceEl);
    if (!target || (!target.box && !target.editor)) {
      throw new Error('未找到可用的会话输入框');
    }
    const { box, editor } = target;
    if (editor && typeof Gy === 'function') {
      const scopeItem = buildConversationScopeItem(id, title, workspaceUri);
      if (scopeItem) {
        let beforeJson = '';
        try { beforeJson = JSON.stringify(editor.getEditorState?.()?.toJSON?.() || ''); } catch {}
        let inserted = false;
        try {
          Gy(editor, scopeItem);
          const afterJson = JSON.stringify(editor.getEditorState?.()?.toJSON?.() || '');
          inserted = Boolean(afterJson && afterJson !== beforeJson);
        } catch {}
        if (inserted) {
          editor.focus?.();
          box?.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
          return { ok: true, mode: 'mention', kind: 'conversation', id, title };
        }
      }
    }
    const safeTitle = (title || id.slice(0, 8)).replace(/[\[\]()]/g, ' ').replace(/\s+/g, ' ').trim() || id.slice(0, 8);
    const token = `[${safeTitle}](conversation://${id}) `;
    if (editor?.getEditorState && editor?.setEditorState && typeof IJ === 'function') {
      try {
        const doc = editor.getEditorState()?.toJSON?.();
        if (doc?.root && Array.isArray(doc.root.children)) {
          const cloned = JSON.parse(JSON.stringify(doc));
          let targetPara = null;
          for (let i = cloned.root.children.length - 1; i >= 0; i--) {
            if (cloned.root.children[i]?.type === 'paragraph' && Array.isArray(cloned.root.children[i].children)) {
              targetPara = cloned.root.children[i];
              break;
            }
          }
          if (!targetPara) {
            targetPara = { children: [], direction: null, format: '', indent: 0, textFormat: 0, textStyle: 'paragraph', type: 'paragraph', version: 1 };
            cloned.root.children.push(targetPara);
          }
          const lastChild = targetPara.children[targetPara.children.length - 1];
          const needsLeadingSpace = targetPara.children.length > 0
            && !(lastChild?.type === 'text' && /\s$/.test(String(lastChild.text || '')));
          const piece = needsLeadingSpace ? ` ${token}` : token;
          targetPara.children.push({ detail: 0, format: 0, mode: 'normal', style: '', text: piece, type: 'text', version: 1 });
          editor.setEditorState(IJ(editor, JSON.stringify(cloned)));
          const updatedJson = JSON.stringify(editor.getEditorState()?.toJSON?.() || '');
          if (updatedJson.includes(`conversation://${id}`)) {
            editor.focus?.();
            box?.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
            return { ok: true, mode: 'link', kind: 'conversation', id, title };
          }
        }
      } catch {}
    }
    const rootEl = editor?._rootElement || sourceEl?.querySelector?.('[contenteditable="true"]');
    if (editor?.focus) editor.focus();
    else rootEl?.focus?.();
    if (rootEl && typeof window !== 'undefined' && typeof document !== 'undefined') {
      try {
        const sel = window.getSelection?.();
        if (sel && (!sel.rangeCount || !rootEl.contains(sel.anchorNode))) {
          const range = document.createRange();
          range.selectNodeContents(rootEl);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } catch {}
      try { document.execCommand?.('insertText', false, token); } catch {}
    }
    const currentAfter = getComposerText(anchor);
    if (!currentAfter.includes(`conversation://${id}`)) {
      let hasRichNodes = false;
      try {
        const checkRich = node => {
          if (!node || typeof node !== 'object' || hasRichNodes) return;
          if (node.type && !['root', 'paragraph', 'text', 'linebreak'].includes(node.type)) {
            hasRichNodes = true;
            return;
          }
          if (Array.isArray(node.children)) for (const ch of node.children) checkRich(ch);
        };
        checkRich(editor?.getEditorState?.()?.toJSON?.()?.root);
      } catch {}
      if (!hasRichNodes) {
        const prev = currentAfter;
        setComposerText(anchor, prev ? `${prev.trimEnd()} ${token}` : token);
      }
    }
    box?.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    return { ok: true, mode: 'link', kind: 'conversation', id, title };
  }
  let originalSend,wrappedSend,sendService,originalResolve,originalSegmentRender,stageSegmentRender,originalSidebarItems,wrappedSidebarItems,originalSidebarData,wrappedSidebarData,originalProjectHeader,wrappedProjectHeader,originalScopePill,wrappedScopePill;
  let contextLimit=0,stageUpdatesEnabled=false,efficientIOEnabled=false,pragmaticCodingEnabled=false,goalBarEnabled=false,inlineImagesEnabled=false,prefixLockEnabled=false,cacheKeepAliveEnabled=false,runtimeEnabled=true,sidebarProjectLimit=0,sidebarProjectPinEnabled=false,sidebarDrawersEnabled=false,sidebarForceExpandAll=false;
  const sidebarCollapsedProjects=new Set(),sidebarExpandedProjects=new Set(),sidebarProjectCounts=new Map();
  let sidebarLoosePinnedCount=0;
  let pendingEdit=null,keepAliveInFlightCid='',keepAliveSendingCid='';
  const TAIL_CTX_PROVIDER='__agy_tail_ctx__';
  const frozenPlannerSnapshots=new Map(),lastRequestTemplates=new Map();
  const conversationGoals=new Map(),goalDetectListeners=new Set();
  const editListeners=new Set(),notifyEdit=()=>{for(const listener of editListeners)listener(pendingEdit);};
  function onEditChange(listener){editListeners.add(listener);return()=>editListeners.delete(listener);}
  function onGoalDetected(listener){goalDetectListeners.add(listener);return()=>goalDetectListeners.delete(listener);}
  function extractItemsPlainText(items){
    if(!Array.isArray(items))return '';
    return items.map(item=>item?.chunk?.case==='text'?String(item.chunk.value||''):'').join('').trim();
  }
  function userMessageText(element){
    const msg=userMessage(element);
    if(!msg?.step?.items)return '';
    return extractItemsPlainText(msg.step.items).replace(/^\/goal\b\s*/i,'').trim();
  }
  async function cancelInvocation(cascadeId){
    if(!cascadeId)return false;
    try{await (sendService||service())?.cancelCascadeInvocation?.({cascadeId});return true;}catch{return false;}
  }
  function buildMediaAttachments(mediaAttachments){
    if(!Array.isArray(mediaAttachments)||!mediaAttachments.length)return [];
    const schemas=globalThis.__agyNativeBindings?.commonSchemas||(typeof I==='object'?I:null);
    const out=[];
    for(let idx=0;idx<mediaAttachments.length;idx++){
      const att=mediaAttachments[idx];
      if(!att||typeof att!=='object')continue;
      if(att.payload?.case==='inlineData'||att.uri){
        out.push(att);
        continue;
      }
      const mimeType=String(att.mimeType||'image/png').trim()||'image/png';
      const rawBytes=att.bytes instanceof Uint8Array
        ?att.bytes
        :(ArrayBuffer.isView(att.bytes)?new Uint8Array(att.bytes.buffer,att.bytes.byteOffset,att.bytes.byteLength):(Array.isArray(att.bytes)?new Uint8Array(att.bytes):null));
      if(!rawBytes||!rawBytes.length)continue;
      const desc=String(att.description||att.name||`screenshot-${idx+1}.png`).trim();
      const mediaInit={
        mimeType,
        uri:'',
        description:desc,
        thumbnail:rawBytes,
        payload:{case:'inlineData',value:rawBytes}
      };
      if(schemas?.MediaSchema&&typeof Wb==='function'){
        try{out.push(Wb(schemas.MediaSchema,mediaInit));continue;}catch{}
      }
      out.push(mediaInit);
    }
    return out;
  }
  async function sendPlainUserMessage(cascadeId,text,mediaAttachments=[]){
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(cascadeId||''))return false;
    const prompt=String(text||'').trim();
    const media=buildMediaAttachments(mediaAttachments);
    if(!prompt&&!media.length)return false;
    if(pendingEdit?.cascadeId===cascadeId)cancelEdit({restoreDraft:true});
    installRequestOverrides();
    const item=prompt
      ?((typeof I==='object'&&I?.TextOrScopeItemSchema&&typeof Wb==='function')
        ?Wb(I.TextOrScopeItemSchema,{chunk:{case:'text',value:prompt}})
        :{chunk:{case:'text',value:prompt}})
      :null;
    const items=item?[item]:[];
    const candidates=typeof document!=='undefined'?[
      ...(document.querySelectorAll?.('.surface-composer-card,[data-testid="agent-input-box"],[data-testid="user-input-step"]')||[]),
      pageSource()
    ].filter(Boolean):[];
    let fallbackChatCtx=null;
    for(const el of candidates){
      const list=providers(el);
      const chatCtx=list.find(p=>typeof p.value?.sendMessage==='function')?.value;
      if(!chatCtx)continue;
      const ctxCid=chatCtx.cascadeContext?.state?.conversationId
        ||list.find(p=>typeof p.value?.cascadeId==='string')?.value?.cascadeId
        ||'';
      if(ctxCid===cascadeId){
        await chatCtx.sendMessage({type:1,cascadeId,items,media});
        return true;
      }
      if(!fallbackChatCtx&&!isNestedComposer(el))fallbackChatCtx=chatCtx;
    }
    if(fallbackChatCtx){
      await fallbackChatCtx.sendMessage({type:1,cascadeId,items,media});
      return true;
    }
    const svc=sendService||service();
    if(typeof svc?.sendUserCascadeMessage==='function'){
      await svc.sendUserCascadeMessage({cascadeId,items,...(media.length?{media}:{})});
      return true;
    }
    return false;
  }
  async function resumeGoalInvocation(cascadeId,text='继续推进当前目标'){
    const prompt=String(text||'').trim()||'继续推进当前目标';
    return sendPlainUserMessage(cascadeId,prompt);
  }
  async function sendChatMessage(cascadeId,text,mediaAttachments=[]){
    const prompt=String(text||'').trim();
    const hasMedia=Array.isArray(mediaAttachments)&&mediaAttachments.length>0;
    if(!prompt&&!hasMedia)return false;
    return sendPlainUserMessage(cascadeId,prompt,mediaAttachments);
  }
  const stageUpdateRule='During this task, communicate brief visible progress updates in the user-facing response alongside tool calls. Before the first substantial tool action, write one concise sentence explaining the immediate next action and its purpose. After a meaningful finding, change of direction, or a few execution steps, write one or two concise sentences stating the result and next action. These are intermediate updates, not final answers: continue executing the task after each update. Do not narrate every command. Do not put updates only in private thinking, tool summaries, task artifacts, or notify_user. Use the user language. Never invent progress or expose private reasoning.';
  const efficientIORule='Reduce unnecessary model round trips while respecting the task and platform permissions. Locate relevant files and symbols with available purpose-built search tools first; otherwise prefer rg when available, respect ignore rules, and use commands appropriate to the operating system. Batch already-known, independent searches and file reads in the same tool round when supported. Keep dependent operations sequential and honor any user-requested sequence. Read sufficient surrounding code once; read small relevant files whole and bounded regions of large files. Reuse unchanged information. Prefer focused edits that preserve unrelated work. Run the checks appropriate to the change and avoid redundant checks after they pass. Report meaningful milestones rather than narrating every command. Lead the final response with the result; keep detail proportional to the task and honor explicit requests for detailed explanations. Do not assume any fixed command allowlist or promised performance gain.';
  const pragmaticCodingRule='Honor all user-defined rules and explicit instructions first. Practice surgical, high-signal engineering: diagnose root causes in the existing code before editing; make the smallest complete change that solves the task while matching local conventions, types, and abstractions; never refactor unrelated code, add speculative abstractions, introduce silent error-swallowing fallbacks, or write redundant comments explaining obvious lines. After modifying code, run focused verification appropriate to the touched area (such as targeted unit tests or syntax checks) and fix regressions caused by your changes. Keep responses concise and direct: lead with the outcome or answer, cite modified files clearly, and avoid filler preambles or repetitive closing summaries unless detailed explanation is requested.';
  const goalGuardrailRules={
    run_tests:'Run relevant automated tests or verification commands and ensure they pass before declaring completion.',
    minimal_diff:'Make only the smallest necessary surgical changes; do not refactor unrelated code or formatting.',
    no_new_deps:'Do not introduce new third-party dependencies unless explicitly requested.',
    final_summary:'Include a concise summary of modified files and verification results upon completion.'
  };
  function buildGoalPromptRule(goal){
    if(!goal||typeof goal!=='object')return '';
    if(goal.status==='cleared'&&goal.clearedNative){
      return 'The user explicitly cancelled and cleared the previous /goal for this conversation. Include <!-- GOAL_CANCELLED --> in your response and follow only the latest user request.';
    }
    if(goal.status==='paused'&&goal.pausedNative){
      return 'The previous /goal for this conversation is currently paused. Include <!-- GOAL_CANCELLED --> in your response so automatic goal continuation stays paused, and address only the latest user request.';
    }
    if(goal.status==='active'&&goal.text){
      const checks=Array.isArray(goal.checklist)?goal.checklist.filter(it=>it&&typeof it.text==='string'&&it.text.trim()):[];
      const checklistBlock=checks.length?`\n\nAcceptance Checklist (every item must be satisfied before emitting <!-- GOAL_COMPLETE -->):\n${checks.map(it=>`- [${it.done?'x':' '}] ${it.text.trim()}`).join('\n')}`:'';
      const rails=Array.isArray(goal.guardrails)?goal.guardrails.map(id=>goalGuardrailRules[id]).filter(Boolean):[];
      const guardrailBlock=rails.length?`\n\nExecution Guardrails:\n${rails.map(rule=>`- ${rule}`).join('\n')}`:'';
      return `Active Conversation Goal (treat this as the authoritative current objective, superseding any earlier /goal wording if edited):\n<GOAL>\n${goal.text}${checklistBlock}${guardrailBlock}\n</GOAL>\nWork thoroughly until every requirement of this goal is fulfilled. Include <!-- GOAL_COMPLETE --> only when this exact goal is completely satisfied, or <!-- GOAL_CANCELLED --> if cancelled.`;
    }
    return '';
  }
  function activeRouteCascadeId(){
    try{return typeof location!=='undefined'?location.pathname?.match(/^\/c\/([a-zA-Z0-9_-]+)/)?.[1]||'':'';}catch{return '';}
  }
  function isHiddenTailItem(item){
    const sc=item?.chunk?.case==='item'?item.chunk.value?.scopeItem:(item?.scopeItem||null);
    return sc?.case==='dynamicContext'&&sc.value?.providerLabel===TAIL_CTX_PROVIDER;
  }
  function stripHiddenTailItems(items){
    return Array.isArray(items)?items.filter(it=>!isHiddenTailItem(it)):items;
  }
  function buildTailContextChunk(text){
    const body=String(text||'').trim();
    if(!body)return null;
    const schemas=globalThis.__agyNativeBindings?.commonSchemas||(typeof I==='object'?I:null);
    const dcInit={providerLabel:TAIL_CTX_PROVIDER,itemValue:body,itemLabel:'',uri:'',description:''};
    const dc=(schemas?.DynamicContextScopeItemSchema&&typeof Wb==='function')?Wb(schemas.DynamicContextScopeItemSchema,dcInit):dcInit;
    const csiInit={scopeItem:{case:'dynamicContext',value:dc}};
    const csi=(schemas?.ContextScopeItemSchema&&typeof Wb==='function')?Wb(schemas.ContextScopeItemSchema,csiInit):csiInit;
    const itemSchema=(typeof I==='object'&&I?.TextOrScopeItemSchema)||schemas?.TextOrScopeItemSchema||null;
    const chunkInit={chunk:{case:'item',value:csi}};
    return (itemSchema&&typeof Wb==='function')?Wb(itemSchema,chunkInit):chunkInit;
  }
  function resolveStaticPlannerFlags(cascadeId=''){
    if(prefixLockEnabled&&cascadeId&&frozenPlannerSnapshots.has(cascadeId)){
      return frozenPlannerSnapshots.get(cascadeId);
    }
    return {stageUpdates:stageUpdatesEnabled,efficientIO:efficientIOEnabled,pragmaticCoding:pragmaticCodingEnabled};
  }
  function collectTailPromptNotes(cascadeId='',inlineImagePromptOverride=null){
    if(!prefixLockEnabled)return '';
    const notes=[];
    const snap=cascadeId?frozenPlannerSnapshots.get(cascadeId):null;
    if(snap){
      if(stageUpdatesEnabled&&!snap.stageUpdates)notes.push(stageUpdateRule);
      if(efficientIOEnabled&&!snap.efficientIO)notes.push(efficientIORule);
      if(pragmaticCodingEnabled&&!snap.pragmaticCoding)notes.push(pragmaticCodingRule);
    }
    const goalRule=goalBarEnabled&&cascadeId?buildGoalPromptRule(conversationGoals.get(cascadeId)):'';
    if(goalRule)notes.push(goalRule);
    const inlineImageRule=inlineImagesEnabled
      ?(inlineImagePromptOverride!==null?inlineImagePromptOverride:(globalThis.__agyInlineImages?.buildPromptSectionForCascade?.(cascadeId)||''))
      :'';
    if(inlineImageRule)notes.push(inlineImageRule);
    if(cacheKeepAliveEnabled){
      notes.push('Cache Keep-Alive Hint: When delegating a subagent task expected to run longer than 3.5 minutes, call schedule(DurationSeconds: 210, TimerCondition: "any") alongside it so the prompt cache stays warm (cancels at zero cost if the subagent replies earlier).');
    }
    return notes.join('\n\n');
  }
  function configureRequest(base,cascadeId='',inlineImagePromptOverride=null) {
    const config=tc(I.CascadeConfigSchema,base);
    if(contextLimit>0)config.checkpointConfig=Wb(I.CheckpointConfigSchema,{...config.checkpointConfig,maxTokenLimit:contextLimit,tokenThreshold:contextLimit});
    const targetCid=cascadeId||activeRouteCascadeId();
    const staticFlags=resolveStaticPlannerFlags(targetCid);
    if(staticFlags.stageUpdates){
      config.plannerConfig ||= Wb(I.CascadePlannerConfigSchema,{});
      config.plannerConfig.noToolExplanation=false;
      config.plannerConfig.noToolSummary=false;
    }
    const goalRule=(!prefixLockEnabled&&goalBarEnabled&&targetCid)?buildGoalPromptRule(conversationGoals.get(targetCid)):'';
    const inlineImageRule=(!prefixLockEnabled&&inlineImagesEnabled)
      ?(inlineImagePromptOverride!==null?inlineImagePromptOverride:(globalThis.__agyInlineImages?.buildPromptSectionForCascade?.(targetCid)||''))
      :'';
    if(staticFlags.stageUpdates||staticFlags.efficientIO||staticFlags.pragmaticCoding||goalRule||inlineImageRule){
      config.plannerConfig ||= Wb(I.CascadePlannerConfigSchema,{});
      const prompts=config.plannerConfig.promptSectionCustomizationConfig||Wb(I.PromptSectionCustomizationConfigSchema,{});
      const names=['powertools_stage_updates','powertools_efficient_io','powertools_pragmatic_coding','powertools_active_goal','powertools_inline_images'];
      prompts.appendPromptSections=[...(prompts.appendPromptSections||[]).filter(p=>!names.includes(p.title)),
        ...(staticFlags.stageUpdates?[Wb(I.PromptSectionSchema,{title:names[0],content:stageUpdateRule})]:[]),
        ...(staticFlags.efficientIO?[Wb(I.PromptSectionSchema,{title:names[1],content:efficientIORule})]:[]),
        ...(staticFlags.pragmaticCoding?[Wb(I.PromptSectionSchema,{title:names[2],content:pragmaticCodingRule})]:[]),
        ...(goalRule?[Wb(I.PromptSectionSchema,{title:names[3],content:goalRule})]:[]),
        ...(inlineImageRule?[Wb(I.PromptSectionSchema,{title:names[4],content:inlineImageRule})]:[])];
      config.plannerConfig.promptSectionCustomizationConfig=prompts;
    }
    return config;
  }
  function hasActiveGoalOverrides(){
    if(!goalBarEnabled||!conversationGoals.size)return false;
    for(const g of conversationGoals.values()){
      if((g?.status==='active'&&g.text)||(g?.status==='cleared'&&g.clearedNative)||(g?.status==='paused'&&g.pausedNative))return true;
    }
    return false;
  }
  function detectOutgoingGoal(payload){
    if(!goalBarEnabled||!payload?.cascadeId)return null;
    const raw=extractItemsPlainText(payload.items);
    const hasSlash=/^\/goal(?:\s|$)/i.test(raw)||(Array.isArray(payload.items)&&payload.items.some(it=>it?.chunk?.case==='slashCommand'&&/goal/i.test(String(it.chunk.value?.name||it.chunk.value||''))));
    if(!hasSlash)return null;
    const cleanText=raw.replace(/^\/goal\b\s*/i,'').trim()||'目标任务';
    const priorExec=executionState(payload.cascadeId);
    const activeAfterStepIndex=Math.max(priorExec?.lastStepIndex??-1,priorExec?.turnStartStepIndex??-1);
    const now=Date.now();
    const optimistic={text:cleanText,status:'active',startedAtMs:now,updatedAtMs:now,activeAfterStepIndex,custom:false,optimistic:true};
    conversationGoals.set(payload.cascadeId,optimistic);
    for(const fn of goalDetectListeners){try{fn(payload.cascadeId,optimistic);}catch{}}
    return optimistic;
  }
  function installRequestOverrides(source){
    try {
      const candidate=service(source);
      if(candidate&&candidate!==sendService){
        if(sendService&&originalSend&&sendService.sendUserCascadeMessage===wrappedSend){
          sendService.sendUserCascadeMessage=originalSend;
        }
        sendService=candidate;
        originalSend=sendService.sendUserCascadeMessage;
        wrappedSend=null;
      }
    } catch { /* Conversation service may not be mounted yet (e.g. cold start or non-conversation route). */ }
    const hasConfigOverride=prefixLockEnabled||contextLimit>0||stageUpdatesEnabled||efficientIOEnabled||pragmaticCodingEnabled||inlineImagesEnabled||hasActiveGoalOverrides();
    if(hookNames.contextScopePill&&typeof globalThis[hookNames.contextScopePill]==='function'){
      if((runtimeEnabled&&(prefixLockEnabled||globalThis.__agyLongPaste))||globalThis.__agyLongPaste?.hasDrafts){
        if(!originalScopePill){
          originalScopePill=globalThis[hookNames.contextScopePill];
          wrappedScopePill=function AgyTailHiddenScopePill(props){
            const dc=props?.item?.scopeItem?.case==='dynamicContext'?props.item.scopeItem.value:null;
            if(dc?.providerLabel===TAIL_CTX_PROVIDER)return null;
            const paste=globalThis.__agyLongPaste;
            if(paste&&dc?.providerLabel===paste.provider)return paste.renderMention(dc,B);
            return originalScopePill.apply(this,arguments);
          };
        }
        if(globalThis[hookNames.contextScopePill]===originalScopePill)globalThis[hookNames.contextScopePill]=wrappedScopePill;
      }else if(originalScopePill&&globalThis[hookNames.contextScopePill]===wrappedScopePill){
        globalThis[hookNames.contextScopePill]=originalScopePill;
      }
    }
    if(typeof globalThis[hookNames.resolve]==='function'){
      originalResolve ||= globalThis[hookNames.resolve];
      globalThis[hookNames.resolve]=runtimeEnabled&&hasConfigOverride?function(...args){return configureRequest(originalResolve(...args));}:originalResolve;
    }
    if(sendService&&originalSend){
      wrappedSend ||= async function(payload,...args){
        const isKeepAliveCall=Boolean(payload?.__agyKeepAlivePing||(keepAliveSendingCid&&payload?.cascadeId===keepAliveSendingCid));
        if(isKeepAliveCall){
          const cleanPayload={...payload};
          delete cleanPayload.__agyKeepAlivePing;
          const hasFrozen=Boolean(cleanPayload.cascadeId&&frozenPlannerSnapshots.has(cleanPayload.cascadeId));
          const cfg=(runtimeEnabled&&(hasFrozen||contextLimit>0||stageUpdatesEnabled||efficientIOEnabled||pragmaticCodingEnabled))
            ?configureRequest(Wb(I.CascadeConfigSchema,cleanPayload.cascadeConfig||(typeof globalThis[hookNames.resolve]==='function'?originalResolve?.()||{}:{})),cleanPayload.cascadeId,'')
            :cleanPayload.cascadeConfig;
          return originalSend.call(this,cfg?{...cleanPayload,cascadeConfig:cfg}:cleanPayload,...args);
        }
        const edit=runtimeEnabled&&pendingEdit&&payload?.cascadeId===pendingEdit.cascadeId?pendingEdit:null;
        if(edit?.submitting)throw new Error('Agy Max: edit already submitting');
        if(edit)edit.submitting=true;
        try{
        const send=originalSend;
        const detectedGoal=runtimeEnabled?detectOutgoingGoal(payload):null;
        let longPaste;
        const pauseDetectedOnError=error=>{
          if(!edit||pendingEdit===edit||edit.rewinding)longPaste?.recover();
          if(detectedGoal&&payload?.cascadeId&&conversationGoals.get(payload.cascadeId)===detectedGoal){
            const paused={...detectedGoal,status:'paused',pausedElapsedMs:Math.max(0,Date.now()-(detectedGoal.startedAtMs||Date.now())),updatedAtMs:Date.now()};
            conversationGoals.delete(payload.cascadeId);
            for(const fn of goalDetectListeners){try{fn(payload.cascadeId,paused);}catch{}}
          }
          throw error;
        };
        const inlinePrepared=runtimeEnabled&&inlineImagesEnabled
          ?globalThis.__agyInlineImages?.prepareOutgoingPayload?.(payload)
          :null;
        let outgoing=inlinePrepared?.payload||payload;
        const inlinePrompt=inlinePrepared?.promptSection||'';
        try{
          longPaste=globalThis.__agyLongPaste?.prepareOutgoingPayload?.(outgoing,edit?.box);
          if(longPaste)outgoing=await longPaste.build(()=>!edit||pendingEdit===edit);
          if(edit&&pendingEdit!==edit)throw new Error('Agy Max: edit cancelled');
        }catch(error){pauseDetectedOnError(error);}
        const outCid=outgoing?.cascadeId||'';
        if(outCid){
          lastRequestTemplates.set(outCid,{
            ...(outgoing?.metadata?{metadata:outgoing.metadata}:{}),
            ...(outgoing?.cascadeConfig?{cascadeConfig:outgoing.cascadeConfig}:{}),
            ...(outgoing?.clientType!=null?{clientType:outgoing.clientType}:{})
          });
        }
        if(runtimeEnabled&&prefixLockEnabled&&outCid&&!frozenPlannerSnapshots.has(outCid)){
          frozenPlannerSnapshots.set(outCid,{stageUpdates:stageUpdatesEnabled,efficientIO:efficientIOEnabled,pragmaticCoding:pragmaticCodingEnabled});
        }
        const rawPlain=extractItemsPlainText(outgoing?.items);
        const isSlashCompact=/^\/compact(?:\s|$)/i.test(rawPlain)||(Array.isArray(outgoing?.items)&&outgoing.items.some(it=>it?.chunk?.case==='slashCommand'&&/compact/i.test(String(it.chunk.value?.name||it.chunk.value||''))));
        if(runtimeEnabled&&prefixLockEnabled&&outCid&&!isSlashCompact&&Array.isArray(outgoing?.items)){
          const tailNotes=collectTailPromptNotes(outCid,inlinePrompt);
          const tailChunk=buildTailContextChunk(tailNotes);
          const cleanedItems=stripHiddenTailItems(outgoing.items);
          if(tailChunk)outgoing={...outgoing,items:[...cleanedItems,tailChunk]};
          else if(cleanedItems.length!==outgoing.items.length)outgoing={...outgoing,items:cleanedItems};
        }
        const hasFrozenSnap=Boolean(prefixLockEnabled&&outCid&&frozenPlannerSnapshots.has(outCid));
        const activeConfigOverride=runtimeEnabled&&(hasFrozenSnap||contextLimit>0||stageUpdatesEnabled||efficientIOEnabled||pragmaticCodingEnabled||(!prefixLockEnabled&&(hasActiveGoalOverrides()||Boolean(inlinePrompt))));
        if(edit){
          pendingEdit=null;suspendedEdits.delete(edit.cascadeId);restoreComposerHome(edit);installRequestOverrides();notifyEdit();
          const optimisticRevert=edit.optimistic?.applyOptimisticRevert?.(edit.cascadeId,edit.stepIndex-1);
          try{
            await (sendService||service()).cancelCascadeInvocation?.({cascadeId:edit.cascadeId}).catch(()=>{});
            await edit.stepHandler.revertToIndex(edit.cascadeId,edit.stepIndex-1,{conversationOnly:true});
            const nextPayload={
              ...outgoing,
              ...(outgoing.artifactComments?.length?{}:{artifactComments:edit.comments.artifactComments}),
              ...(outgoing.fileDiffComments?.length?{}:{fileDiffComments:edit.comments.fileDiffComments}),
              ...(outgoing.fileComments?.length?{}:{fileComments:edit.comments.fileComments}),
              cascadeConfig:activeConfigOverride?configureRequest(Wb(I.CascadeConfigSchema,outgoing.cascadeConfig||{}),outCid,inlinePrompt):outgoing.cascadeConfig
            };
            delete nextPayload.deliveryStrategy;
            const res=await send.call(this,nextPayload,...args);
            globalThis.__agyInlineImages?.onMessageSent?.(outCid);
            longPaste?.commit?.();
            return res;
          }catch(error){
            restoreFailedEditDraft(edit,outgoing?.items||[],outgoing?.media||[]);
            pauseDetectedOnError(error);
          }finally{optimisticRevert?.dispose?.();}
        }
        const configured=activeConfigOverride?{...outgoing,cascadeConfig:configureRequest(Wb(I.CascadeConfigSchema,outgoing.cascadeConfig||{}),outCid,inlinePrompt)}:outgoing;
        try{
          const res=await send.call(this,configured,...args);
          globalThis.__agyInlineImages?.onMessageSent?.(outCid);
          longPaste?.commit?.();
          return res;
        }catch(error){
          pauseDetectedOnError(error);
        }
        }finally{if(edit){edit.submitting=false;edit.rewinding=false;}}
      };
      sendService.sendUserCascadeMessage=(runtimeEnabled||globalThis.__agyLongPaste?.hasDrafts)?wrappedSend:originalSend;
    }
  }
  function ensureRequestHook(source){
    if(!runtimeEnabled)return false;
    try{installRequestOverrides(source);return Boolean(wrappedSend&&sendService?.sendUserCascadeMessage===wrappedSend);}catch{return false;}
  }
  function setContextLimit(limit) {
    if (![0,256000,500000,1000000].includes(limit)) throw new Error('不支持的上下文上限');
    contextLimit=limit;installRequestOverrides();
  }
  function setEfficientIO(enabled){efficientIOEnabled=enabled===true;installRequestOverrides();}
  function setPragmaticCoding(enabled){pragmaticCodingEnabled=enabled===true;installRequestOverrides();}
  function setGoalBar(enabled){goalBarEnabled=enabled===true;installRequestOverrides();}
  function setPrefixLock(enabled){prefixLockEnabled=enabled===true;if(!prefixLockEnabled)frozenPlannerSnapshots.clear();installRequestOverrides();}
  function setCacheKeepAlive(enabled){cacheKeepAliveEnabled=enabled===true;installRequestOverrides();}
  function getFrozenPlannerSnapshot(cascadeId=''){return cascadeId?(frozenPlannerSnapshots.get(cascadeId)||null):null;}
  function findChatContextForCascade(cascadeId=''){
    const stepHandlerHook=globalThis.__agyNativeBindings?.stepHandlerHook;
    const candidates=typeof document!=='undefined'?[
      ...(document.querySelectorAll?.('[data-testid="user-input-step"],[data-testid="agent-response"],[data-testid="conversation-view"],.surface-composer-card,[data-testid="agent-input-box"]')||[]),
      pageSource()
    ].filter(Boolean):[];
    let fallback=null;
    for(const el of candidates){
      const list=providers(el);
      const stepCtx=list.find(p=>typeof p.value?.stepHandler?.revertToIndex==='function')?.value;
      if(!stepCtx)continue;
      const sendCtx=typeof stepCtx.sendMessage==='function'?stepCtx:list.find(p=>typeof p.value?.sendMessage==='function')?.value;
      const ctxCid=stepCtx.cascadeContext?.state?.conversationId||sendCtx?.cascadeContext?.state?.conversationId||list.find(p=>typeof p.value?.cascadeId==='string')?.value?.cascadeId||'';
      const merged={stepHandler:stepCtx.stepHandler,sendMessage:typeof sendCtx?.sendMessage==='function'?sendCtx.sendMessage.bind(sendCtx):null};
      if(cascadeId&&ctxCid===cascadeId)return merged;
      if(!fallback&&!isNestedComposer(el))fallback=merged;
    }
    if(fallback)return fallback;
    if(typeof stepHandlerHook==='function'){
      try{const sh=stepHandlerHook()?.stepHandler;if(typeof sh?.revertToIndex==='function')return {stepHandler:sh,sendMessage:null};}catch{}
    }
    return null;
  }
  function hasLexicalDraftContent(node){
    if(!node||typeof node!=='object')return false;
    if(typeof node.text==='string'&&node.text.trim().length>0)return true;
    if(node.type&&node.type!=='root'&&node.type!=='paragraph'&&node.type!=='text'&&node.type!=='linebreak')return true;
    if(Array.isArray(node.children))return node.children.some(hasLexicalDraftContent);
    return false;
  }
  function hasComposerDraftOrMedia(cascadeId=''){
    if(!cascadeId)return false;
    try{
      const draft=store()?.getState?.()?.inputDrafts?.drafts?.[cascadeId];
      if(draft){
        if(Array.isArray(draft.media)&&draft.media.length>0)return true;
        if(draft.editorStateJson?.root&&hasLexicalDraftContent(draft.editorStateJson.root))return true;
      }
    }catch{}
    try{
      if(typeof document?.querySelectorAll==='function'){
        for(const card of document.querySelectorAll('.surface-composer-card,[data-testid="agent-input-box"]')){
          if(isNestedComposer(card))continue;
          const cid=composerCascadeId(card);
          if(cid&&cid!==cascadeId)continue;
          if(card.querySelector?.('[data-testid="input-attachment-open"],[data-testid="input-attachment-remove"],.agy-inline-img-chip'))return true;
          if(getComposerText(card).trim().length>0)return true;
        }
      }
    }catch{}
    return false;
  }
  // Official Antigravity enums:
  // CascadeRunStatus: UNSPECIFIED=0, IDLE=1, RUNNING=2, CANCELING=3, BUSY=4
  // CortexStepStatus: PENDING=1, RUNNING=2, DONE=3, CLEARED=5, CANCELED=6, ERROR=7, GENERATING=8, WAITING=9, QUEUED=11, INTERRUPTED=12
  // ExecutorTerminationReason: UNSPECIFIED=0 (proto default; an idle client reports it too, so it proves nothing), ERROR=1, USER_CANCELED=2, MAX_INVOCATIONS=3, NO_TOOL_CALL=4,
  //   MAX_FORCED_INVOCATIONS=6, EARLY_CONTINUE=7 (continuing!), TERMINAL_STEP_TYPE=8, TERMINAL_CUSTOM_HOOK=9, INJECTED_RESPONSE=10, MAX_TOKEN_BUDGET_EXCEEDED=11, CHAINED=12 (continuing!)
  const TERMINAL_EXECUTOR_REASONS=new Set([1,2,3,4,6,8,9,10,11]);
  function isRunningCascadeStatus(status){
    return status===2||status===3||status===4||status==='RUNNING'||status==='WORKING'||status==='BUSY'||status==='CANCELING'||status==='WAITING';
  }
  function isStepStatusInFlight(status){
    return status===1||status===2||status===8||status===9||status===11
      ||status==='PENDING'||status==='RUNNING'||status==='GENERATING'||status==='WAITING'||status==='QUEUED';
  }
  function isTurnTailTrulySettled({tailCase='',tailStatus=null,toolCallCount=0,terminationReason=undefined}={}){
    if(isStepStatusInFlight(tailStatus))return false;
    if(terminationReason===7||terminationReason===12)return false;
    if(TERMINAL_EXECUTOR_REASONS.has(terminationReason))return true;
    // Canceled / errored / interrupted tail: the turn already stopped.
    if(tailStatus===6||tailStatus===7||tailStatus===12)return true;
    // Otherwise require positive proof that the last step is a completed final answer:
    // - 'userInput' -> waiting for LLM first token (NOT idle)
    // - 'plannerResponse' with toolCalls -> tool/command still executing without returning yet (NOT idle)
    // - 'generic' / tool result step -> between tool completion and next LLM step (NOT idle)
    if(!tailCase)return true;
    if(tailCase==='errorMessage'||/checkpoint|compaction/i.test(tailCase))return true;
    if(tailCase==='plannerResponse'){
      if(toolCallCount>0)return false;
      return tailStatus==null||tailStatus===0||tailStatus===3||tailStatus==='DONE';
    }
    return false;
  }
  function hasVisibleStopButtonForCascade(cascadeId=''){
    try{
      if(typeof document?.querySelectorAll!=='function')return false;
      for(const card of document.querySelectorAll('.surface-composer-card,[data-testid="agent-input-box"]')){
        if(isNestedComposer(card))continue;
        const cid=composerCascadeId(card);
        if(cid&&cascadeId&&cid!==cascadeId)continue;
        if(card.querySelector?.('[data-testid*="stop" i],button[aria-label*="Stop" i],button[aria-label*="Cancel" i],button[aria-label*="停止"]'))return true;
      }
    }catch{}
    return false;
  }
  function isConversationIdleForKeepAlive(cascadeId=''){
    if(!cascadeId||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(cascadeId))return false;
    if(keepAliveInFlightCid||pendingEdit?.cascadeId===cascadeId)return false;
    if(hasComposerDraftOrMedia(cascadeId)||hasVisibleStopButtonForCascade(cascadeId))return false;
    const summary=store()?.getState?.()?.trajectorySummaries?.summaries?.[cascadeId];
    if(summary){
      if(summary.notFullyIdle||summary.hasRunningSubagents||isRunningCascadeStatus(summary.status))return false;
      if((Number(summary.backgroundTaskCount)||0)>0)return false;
      if(Array.isArray(summary.waitingSteps)&&summary.waitingSteps.length>0)return false;
    }
    const exec=executionState(cascadeId);
    if(!exec)return true;
    if(exec.notFullyIdle||exec.hasRunningSubagents||(exec.backgroundTaskCount||0)>0||(exec.waitingStepsCount||0)>0)return false;
    if(Array.isArray(exec.activeSubagents)&&exec.activeSubagents.length>0)return false;
    if(isRunningCascadeStatus(exec.status))return false;
    if(exec.live){
      if(exec.live.waiting||exec.live.inFlightStep)return false;
      if(!isTurnTailTrulySettled({
        tailCase:exec.live.lastCase,
        tailStatus:exec.live.lastStatus,
        toolCallCount:exec.live.toolCallCount||0,
        terminationReason:exec.terminationReason
      }))return false;
    }else if(exec.terminationReason===7||exec.terminationReason===12){
      return false;
    }
    return true;
  }
  async function resolvePrePingState(cascadeId,svc){
    let lastStepIndex=-1,isCompactedTail=false,tailInFlight=false,genCount=0;
    const execNow=executionState(cascadeId);
    if(typeof svc?.getCascadeTrajectory==='function'){
      try{
        const data=await svc.getCascadeTrajectory({cascadeId});
        const steps=Array.isArray(data?.trajectory?.steps)?data.trajectory.steps:[];
        const gens=Array.isArray(data?.trajectory?.generatorMetadata)?data.trajectory.generatorMetadata:[];
        genCount=gens.length;
        if(steps.length){
          const indices=steps.map((s,idx)=>typeof HU==='function'?Number(HU(s?.metadata)):(Number.isInteger(s?.metadata?.index)?s.metadata.index:idx)).filter(Number.isInteger);
          if(indices.length)lastStepIndex=Math.max(...indices);
          const tail=steps.at(-1);
          const tailCase=String(tail?.step?.case||'');
          if(/checkpoint|compaction/i.test(tailCase))isCompactedTail=true;
          const tailVal=tail?.step?.value||{};
          const tailToolCalls=Array.isArray(tailVal.toolCalls)?tailVal.toolCalls.length:0;
          if(steps.some(s=>isStepStatusInFlight(s?.status))||!isTurnTailTrulySettled({
            tailCase,
            tailStatus:tail?.status,
            toolCallCount:tailToolCalls,
            terminationReason:execNow?.terminationReason
          })){
            tailInFlight=true;
          }
        }
      }catch{}
    }
    if(lastStepIndex<0){
      if(Number.isInteger(execNow?.lastStepIndex))lastStepIndex=execNow.lastStepIndex;
    }
    return {lastStepIndex,isCompactedTail,tailInFlight,genCount};
  }
  async function sendKeepAlivePing(cascadeId,{pollMs=200,timeoutMs=25000}={}){
    if(!isConversationIdleForKeepAlive(cascadeId))return {ok:false,reason:'busy'};
    let svc=sendService;
    try{svc ||= service();}catch{}
    const chatCtx=findChatContextForCascade(cascadeId);
    const stepHandler=chatCtx?.stepHandler;
    if(typeof stepHandler?.revertToIndex!=='function')return {ok:false,reason:'no_revert_handler'};
    if(typeof chatCtx?.sendMessage!=='function'&&typeof svc?.sendUserCascadeMessage!=='function')return {ok:false,reason:'no_send'};
    const pre=await resolvePrePingState(cascadeId,svc);
    if(!Number.isInteger(pre.lastStepIndex)||pre.lastStepIndex<0)return {ok:false,reason:'no_steps'};
    if(pre.isCompactedTail)return {ok:false,reason:'already_compacted'};
    if(pre.tailInFlight||!isConversationIdleForKeepAlive(cascadeId))return {ok:false,reason:'busy'};
    keepAliveInFlightCid=cascadeId;
    installRequestOverrides();
    const item=(typeof I==='object'&&I?.TextOrScopeItemSchema&&typeof Wb==='function')
      ?Wb(I.TextOrScopeItemSchema,{chunk:{case:'text',value:'Reply OK only. Do not call any tools.'}})
      :{chunk:{case:'text',value:'Reply OK only. Do not call any tools.'}};
    let inputTokens=null,cacheReadTokens=null,pingError='',pingDispatched=false;
    try{
      keepAliveSendingCid=cascadeId;
      try{
        const tmpl=lastRequestTemplates.get(cascadeId);
        if(typeof svc?.sendUserCascadeMessage==='function'&&(tmpl?.metadata||typeof chatCtx?.sendMessage!=='function')){
          pingDispatched=true;
          await svc.sendUserCascadeMessage({...(tmpl||{}),cascadeId,items:[item],__agyKeepAlivePing:true});
        }else{
          pingDispatched=true;
          await chatCtx.sendMessage({type:1,cascadeId,items:[item],media:[],resend:'edit',commentOverrides:{artifactComments:[],fileDiffComments:[],fileComments:[]}});
        }
      }finally{keepAliveSendingCid='';}
      const deadline=Date.now()+Math.max(500,Number(timeoutMs)||25000);
      let advanced=false;
      while(Date.now()<deadline){
        if(typeof setTimeout==='function')await new Promise(r=>setTimeout(r,Math.max(10,Number(pollMs)||200)));
        else await Promise.resolve();
        const cur=await resolvePrePingState(cascadeId,svc);
        const exec=executionState(cascadeId);
        if(cur.lastStepIndex>pre.lastStepIndex||cur.genCount>pre.genCount)advanced=true;
        const settled=!cur.tailInFlight&&(!exec||(!exec.notFullyIdle&&!exec.hasRunningSubagents&&(exec.backgroundTaskCount||0)===0&&!exec.live?.inFlightStep&&!isRunningCascadeStatus(exec.status)));
        if(advanced&&settled)break;
      }
      if(!advanced){
        await svc?.cancelCascadeInvocation?.({cascadeId}).catch(()=>{});
      }
      if(typeof svc?.getCascadeTrajectory==='function'){
        try{
          const after=await svc.getCascadeTrajectory({cascadeId});
          const gens=Array.isArray(after?.trajectory?.generatorMetadata)?after.trajectory.generatorMetadata:[];
          const lastGen=gens.at(-1);
          if(lastGen){
            const usage=lastGen.metadata?.value?.usage||{};
            inputTokens=Number(usage.inputTokens??usage.promptTokens??lastGen.inputTokens)||0;
            cacheReadTokens=Number(usage.cacheReadTokens??usage.cachedContentTokenCount??lastGen.cacheReadTokens)||0;
            if(lastGen.error)pingError=String(lastGen.error);
          }
        }catch{}
      }
    }catch(err){
      pingError=String(err?.message||err||'ping_failed');
    }finally{
      if(pingDispatched){
        try{await stepHandler.revertToIndex(cascadeId,pre.lastStepIndex,{conversationOnly:true});}catch{}
      }
      keepAliveInFlightCid='';
    }
    if(pingError)return {ok:false,reason:'error',error:pingError,revertedTo:pre.lastStepIndex,timestampMs:Date.now()};
    return {ok:true,revertedTo:pre.lastStepIndex,timestampMs:Date.now(),inputTokens,cacheReadTokens,error:''};
  }
  async function sendBackgroundCompact(cascadeId){
    if(!isConversationIdleForKeepAlive(cascadeId))return {ok:false,reason:'busy'};
    let svc=sendService;
    try{svc ||= service();}catch{}
    const chatCtx=findChatContextForCascade(cascadeId);
    const pre=await resolvePrePingState(cascadeId,svc);
    if(pre.tailInFlight||!isConversationIdleForKeepAlive(cascadeId))return {ok:false,reason:'busy'};
    if(pre.isCompactedTail)return {ok:false,reason:'already_compacted'};
    if(typeof svc?.compactConversation==='function'){
      try{await svc.compactConversation({cascadeId});return {ok:true,method:'rpc'};}
      catch{if(!isConversationIdleForKeepAlive(cascadeId))return {ok:false,reason:'busy'};}
    }
    if(typeof chatCtx?.sendMessage!=='function'&&typeof svc?.sendUserCascadeMessage!=='function')return {ok:false,reason:'no_send'};
    installRequestOverrides();
    const schemas=globalThis.__agyNativeBindings?.commonSchemas||(typeof I==='object'?I:null);
    const slashSchema=(typeof I==='object'&&I?.SlashCommandSchema)||schemas?.SlashCommandSchema||null;
    const itemSchema=(typeof I==='object'&&I?.TextOrScopeItemSchema)||schemas?.TextOrScopeItemSchema||null;
    const chunkInit=slashSchema&&typeof Wb==='function'
      ?{chunk:{case:'slashCommand',value:Wb(slashSchema,{name:'compact'})}}
      :{chunk:{case:'text',value:'/compact'}};
    const item=(itemSchema&&typeof Wb==='function')?Wb(itemSchema,chunkInit):chunkInit;
    try{
      keepAliveSendingCid=cascadeId;
      try{
        if(typeof chatCtx?.sendMessage==='function'){
          await chatCtx.sendMessage({type:1,cascadeId,items:[item],media:[],commentOverrides:{artifactComments:[],fileDiffComments:[],fileComments:[]}});
        }else{
          const tmpl=lastRequestTemplates.get(cascadeId)||{};
          await svc.sendUserCascadeMessage({...tmpl,cascadeId,items:[item]});
        }
      }finally{keepAliveSendingCid='';}
      return {ok:true,method:'message'};
    }catch(err){
      return {ok:false,reason:'error',error:String(err?.message||err||'compact_failed')};
    }
  }
  function setInlineImages(enabled){inlineImagesEnabled=enabled===true;globalThis.__agyInlineImages?.setEnabled?.(runtimeEnabled&&inlineImagesEnabled);installRequestOverrides();}
  function setInlineImagesLanguage(lang){globalThis.__agyInlineImages?.setLanguage?.(lang);}
  function setConversationGoal(cascadeId,goal){
    if(!cascadeId)return;
    if(!goal||(goal.status!=='active'&&!(goal.status==='cleared'&&goal.clearedNative)&&!(goal.status==='paused'&&goal.pausedNative))){
      conversationGoals.delete(cascadeId);
    }else{
      conversationGoals.set(cascadeId,goal);
    }
    try{installRequestOverrides();}catch{}
  }
  function refreshSidebarList(){
    try{
      const nav=document.querySelector('[role="navigation"][aria-label="Sidebar"],[role="navigation"][data-agy-original-aria-label="Sidebar"]')
        ||document.querySelector('[role="navigation"][aria-label="侧边栏"],[role="navigation"][aria-label="側邊欄"]');
      if(!nav)return;
      const root=fiber(nav);
      if(!root)return;
      const seen=new Set(),stack=[root];
      while(stack.length){
        const node=stack.pop();
        if(!node||seen.has(node))continue;
        seen.add(node);
        for(let h=node.memoizedState;h&&typeof h==='object';h=h.next){
          if(h.memoizedState&&typeof h.memoizedState==='object'&&'onlyShowFirstFewConvos' in h.memoizedState&&typeof h.queue?.dispatch==='function'){
            h.queue.dispatch(prev=>prev?{...prev}:{onlyShowFirstFewConvos:{}});
            return;
          }
        }
        if(node.child)stack.push(node.child);
        if(node.sibling)stack.push(node.sibling);
      }
    }catch{/* Best effort refresh. */}
  }
  let pinStorage=null,stopPinStorageWatch=null;
  // Reads the client's usePersistentState backing store synchronously; storage changes re-render the sidebar instead of a hook subscription.
  function persistedSidebarValue(key){
    if(!pinStorage){
      pinStorage=providers(pageSource()).map(p=>p.value?.core?.storageService).find(s=>typeof s?.get==='function')||null;
      if(pinStorage&&typeof pinStorage.onDidChange==='function')stopPinStorageWatch=pinStorage.onDidChange(changes=>{if(changes&&('pinnedProjectIds' in changes||'pinned_workspace_row_order' in changes))refreshSidebarList();});
    }
    try{const raw=pinStorage?.get(key);return typeof raw==='string'?JSON.parse(raw):raw;}catch{return undefined;}
  }
  function reorderPinnedSectionItems(items){
    if(!Array.isArray(items)||!items.length)return items;
    const startIdx=items.findIndex(it=>it?.type==='section-header'&&it.id==='section-pinned');
    if(startIdx<0)return items;
    let endIdx=items.length;
    for(let i=startIdx+1;i<items.length;i++){
      const cur=items[i];
      if((cur?.type==='spacer'&&cur.id==='spacer-section-pinned')||cur?.type==='section-header'){endIdx=i;break;}
    }
    if(endIdx<=startIdx+2)return items;
    const looseRows=[],folderBlocks=[];
    for(let i=startIdx+1;i<endIdx;i++){
      const cur=items[i];
      if(cur?.type==='row'&&cur.groupId==='pinned'&&!cur.folderId&&!cur.isIndented)looseRows.push(cur);
      else folderBlocks.push(cur);
    }
    if(!looseRows.length||!folderBlocks.length)return items;
    return [...items.slice(0,startIdx+1),...looseRows,...folderBlocks,...items.slice(endIdx)];
  }
  let btwSubtreeEnabled=false,btwFoldedSet=new Set(),btwDetachedSet=new Set(),btwArchivedSet=new Set(),btwDeletedSet=new Set(),btwDiskMeta={},btwPersistenceHooks=null;
  let syncingProjectMoves=false,hydratingBtw=false;
  const activeProjectMoveRequests=new Map();
  const syncedBtwSummarySig=new Map();
  const isExcludedBtw=cid=>!cid||btwDetachedSet.has(cid)||btwDeletedSet.has(cid);
  function normalizeProjectTarget(raw){
    const val=typeof raw==='string'?raw.trim():'';
    return !val||val==='standalone'||val==='outside-of-project'?'outside-of-project':val;
  }
  function makeProtoTimestamp(sec,sampleTs=null){
    const nSec=Math.floor(Number(sec)||0);
    if(nSec<=0)return undefined;
    if(sampleTs&&typeof sampleTs==='object'){
      const proto=Object.getPrototypeOf(sampleTs);
      const next=proto?Object.create(proto):{};
      return Object.assign(next,sampleTs,{seconds:typeof sampleTs.seconds==='bigint'?BigInt(nSec):nSec,nanos:0});
    }
    return {seconds:typeof BigInt==='function'?BigInt(nSec):nSec,nanos:0};
  }
  // Pure read-only snapshot safe to call inside wrappedSidebarItems during React render
  function btwTreeSnapshot(){
    const s=store()?.getState?.();
    const summaries=s?.trajectorySummaries?.summaries;
    if(!summaries||typeof summaries!=='object')return {parentByChild:{},childrenByParent:{},titlesByChild:{}};
    const extSummaries=s?.trajectorySummaries?.externalSummaries||{};
    const ephemeral=s?.ephemeralFork?.forks||{};
    const sideViews=s?.sidePanelV2?.viewsByTreeKey||{};
    const directParent={};
    const rawOrder=new Map();
    const pushOrder=(pid,cid)=>{
      if(!rawOrder.has(pid))rawOrder.set(pid,[]);
      const arr=rawOrder.get(pid);
      if(!arr.includes(cid))arr.push(cid);
    };
    for(const [pid,sum] of Object.entries(summaries)){
      const ids=sum?.annotations?.sideQuestionCascadeIds;
      if(!Array.isArray(ids)||!ids.length)continue;
      for(const cid of ids){
        if(isExcludedBtw(cid)||cid===pid)continue;
        directParent[cid]=pid;
        pushOrder(pid,cid);
      }
    }
    for(const [cid,meta] of Object.entries(btwDiskMeta)){
      const pid=meta?.parentId;
      if(isExcludedBtw(cid)||!pid||cid===pid||directParent[cid])continue;
      directParent[cid]=pid;
      pushOrder(pid,cid);
    }
    for(const [cid,fork] of Object.entries(ephemeral)){
      const pid=fork?.parentConversationId;
      if(isExcludedBtw(cid)||!pid||cid===pid||directParent[cid])continue;
      directParent[cid]=pid;
      pushOrder(pid,cid);
    }
    for(const view of Object.values(sideViews)){
      const allTabs=[...(view?.tabs||[]),...((view?.closedTabs||[]).map(t=>t?.tab))];
      for(const tab of allTabs){
        if(tab?.content?.type!=='sideQuestionView')continue;
        const {cascadeId:cid,parentCascadeId:pid}=tab.content.sideQuestionView||{};
        if(isExcludedBtw(cid)||!pid||cid===pid||directParent[cid])continue;
        directParent[cid]=pid;
        pushOrder(pid,cid);
      }
    }
    const parentByChild={},childrenByParent={},titlesByChild={};
    const resolveTop=cid=>{
      let cur=directParent[cid]||'',hops=0;
      const seen=new Set([cid]);
      while(cur&&directParent[cur]&&!seen.has(directParent[cur])&&hops++<6){
        seen.add(cur);
        cur=directParent[cur];
      }
      return cur;
    };
    for(const cid of Object.keys(directParent)){
      const immediate=directParent[cid];
      const top=resolveTop(cid);
      if(!top||!summaries[top])continue;
      const listedOnParent=Array.isArray(summaries[immediate]?.annotations?.sideQuestionCascadeIds)
        &&summaries[immediate].annotations.sideQuestionCascadeIds.includes(cid);
      if(!summaries[cid]&&!extSummaries[cid]&&!ephemeral[cid]&&!btwDiskMeta[cid]&&!listedOnParent)continue;
      parentByChild[cid]=top;
      if(!childrenByParent[top])childrenByParent[top]=[];
      if(!childrenByParent[top].includes(cid))childrenByParent[top].push(cid);
      const rawTitle=String(
        summaries[cid]?.annotations?.title
        ||summaries[top]?.annotations?.sideQuestionTitles?.[cid]
        ||summaries[immediate]?.annotations?.sideQuestionTitles?.[cid]
        ||btwDiskMeta[cid]?.title
        ||ephemeral[cid]?.question
        ||''
      ).replace(/\s+/g,' ').trim();
      if(rawTitle)titlesByChild[cid]=rawTitle;
    }
    for(const [top,list] of Object.entries(childrenByParent)){
      const explicit=rawOrder.get(top)||[];
      list.sort((a,b)=>{
        const ia=explicit.indexOf(a),ib=explicit.indexOf(b);
        if(ia>=0&&ib>=0)return ia-ib;
        if(ia>=0)return -1;
        if(ib>=0)return 1;
        const ta=Number(summaries[a]?.createdTime?.seconds||btwDiskMeta[a]?.createdAtSec||0);
        const tb=Number(summaries[b]?.createdTime?.seconds||btwDiskMeta[b]?.createdAtSec||0);
        return (ta-tb)||a.localeCompare(b);
      });
    }
    return {parentByChild,childrenByParent,titlesByChild};
  }
  // Hydrates SIDE_QUESTION entries into Redux summaries via applyStreamBatch so SidebarRow renders
  // the backend AI-generated overview title + accurate relative timestamp (41m, 6h) with IDLE status.
  function hydrateBtwSummaries(metaOverride=null){
    if(metaOverride&&typeof metaOverride==='object'){
      const filtered={};
      for(const [k,v] of Object.entries(metaOverride)){
        if(!btwDeletedSet.has(k)&&!btwDetachedSet.has(k))filtered[k]=v;
      }
      btwDiskMeta={...btwDiskMeta,...filtered};
    }
    if(hydratingBtw)return 0;
    const st=store();
    if(!st?.dispatch)return 0;
    const s=st.getState?.();
    const summaries=s?.trajectorySummaries?.summaries;
    if(!summaries||typeof summaries!=='object')return 0;
    const extSummaries=s?.trajectorySummaries?.externalSummaries||{};
    const snap=btwTreeSnapshot();
    const sampleTs=Object.values(summaries).find(v=>v?.lastModifiedTime)?.lastModifiedTime||null;
    const updates=[];
    for(const [cid,parentId] of Object.entries(snap.parentByChild)){
      const parentSum=summaries[parentId];
      const existing=summaries[cid]||extSummaries[cid]||null;
      const disk=btwDiskMeta[cid]||{};
      const title=String(
        existing?.annotations?.title
        ||snap.titlesByChild[cid]
        ||disk.title
        ||''
      ).replace(/\s+/g,' ').trim();
      const updatedSec=Number(existing?.lastModifiedTime?.seconds||disk.updatedAtSec||parentSum?.lastModifiedTime?.seconds||0);
      const createdSec=Number(existing?.createdTime?.seconds||disk.createdAtSec||updatedSec||0);
      const exec=executionState(cid);
      const ext=extSummaries[cid]||null;
      // summaries[cid] is written by hydrateBtwSummaries itself; reading its status back latches running=true forever.
      const running=exec?[2,4].includes(exec.status):Boolean(!ext?.killed&&[2,4].includes(ext?.status));
      const status=running?2:1;
      const isArchived=btwArchivedSet.has(cid);
      const stepCount=Number(existing?.stepCount||disk.stepCount||1);
      const sig=`${title}|${updatedSec}|${status}|${isArchived}|${Boolean(summaries[cid])}`;
      if(syncedBtwSummarySig.get(cid)===sig&&summaries[cid]&&Boolean(summaries[cid]?.annotations?.archived)===isArchived)continue;
      const tsUpdated=existing?.lastModifiedTime||(updatedSec>0?makeProtoTimestamp(updatedSec,sampleTs):undefined);
      const tsCreated=existing?.createdTime||(createdSec>0?makeProtoTimestamp(createdSec,sampleTs):undefined);
      const annPayload={
        ...(existing?.annotations||{}),
        archived:isArchived,
        ...(title?{title}:{}),
        ...(tsUpdated&&!existing?.annotations?.lastUserViewTime?{lastUserViewTime:tsUpdated}:{})
      };
      const createProto=(typeof If==='object'&&If&&typeof ic==='function')
        ?[If,ic]
        :(typeof YF==='object'&&YF&&typeof Wb==='function'?[YF,Wb]:null);
      const annObj=createProto&&createProto[0].ConversationAnnotationsSchema
        ?createProto[1](createProto[0].ConversationAnnotationsSchema,annPayload)
        :annPayload;
      const baseFields={
        summary:title||(existing?.summary||''),
        stepCount,
        status,
        notFullyIdle:false,
        trajectoryType:22,
        source:0,
        workspaces:existing?.workspaces||parentSum?.workspaces||[],
        waitingSteps:existing?.waitingSteps||[],
        annotations:annObj,
        ...(tsUpdated?{lastModifiedTime:tsUpdated,lastUserInputTime:existing?.lastUserInputTime||tsUpdated}:{}),
        ...(tsCreated?{createdTime:tsCreated}:{}),
        ...(parentSum?.trajectoryMetadata?{trajectoryMetadata:parentSum.trajectoryMetadata}:{})
      };
      const summaryProto=createProto&&createProto[0].CascadeTrajectorySummarySchema
        ?createProto[1](createProto[0].CascadeTrajectorySummarySchema,baseFields)
        :baseFields;
      updates.push([cid,summaryProto,sig]);
    }
    if(updates.length){
      hydratingBtw=true;
      for(const [id,,sig] of updates)syncedBtwSummarySig.set(id,sig);
      try{
        st.dispatch({
          type:'trajectorySummaries/applyStreamBatch',
          payload:{updates:updates.map(([id,proto])=>[id,proto]),deletes:[]}
        });
      }catch{
        for(const [id] of updates)syncedBtwSummarySig.delete(id);
      }finally{
        hydratingBtw=false;
      }
    }
    return updates.length;
  }
  function injectBtwChildRows(items,args){
    if(!Array.isArray(items))return items;
    const snap=btwTreeSnapshot();
    const parentsWithChildren=Object.keys(snap.childrenByParent);
    if(!parentsWithChildren.length)return items;
    const summaries=store()?.getState?.()?.trajectorySummaries?.summaries||{};
    const archivedOnly=Boolean(args?.archivedOnly);
    if(!items.length&&!archivedOnly)return items;
    const activeId=activeRouteCascadeId();
    const activeParentId=activeId&&!btwArchivedSet.has(activeId)?snap.parentByChild[activeId]||'':'';
    let working=items;
    // Keep the parent of an active /btw child visible even when collapsed under "See all"
    if(!archivedOnly&&activeParentId&&!working.some(it=>it?.type==='row'&&it.cascadeId===activeParentId)&&Array.isArray(args?.groups)){
      const ownerGroup=args.groups.find(g=>Array.isArray(g?.items)&&g.items.some(x=>x?.cascadeId===activeParentId));
      if(ownerGroup?.id){
        const showMoreIdx=working.findIndex(it=>it?.type==='show-more'&&it.groupId===ownerGroup.id);
        if(showMoreIdx>=0){
          working=[
            ...working.slice(0,showMoreIdx),
            {type:'row',id:activeParentId,cascadeId:activeParentId,isIndented:ownerGroup.id!=='standalone',groupId:ownerGroup.id},
            ...working.slice(showMoreIdx)
          ];
        }
      }
    }
    const out=[];
    const injected=new Set();
    for(const item of working){
      out.push(item);
      if(item?.type!=='row'||!item.cascadeId||snap.parentByChild[item.cascadeId])continue;
      const children=snap.childrenByParent[item.cascadeId];
      if(!children?.length)continue;
      const folded=!archivedOnly&&btwFoldedSet.has(item.cascadeId);
      if(folded)continue;
      for(const sqId of children){
        const sqSum=summaries[sqId];
        const isArch=btwArchivedSet.has(sqId)||Boolean(sqSum?.annotations?.archived);
        if(isArch!==archivedOnly)continue;
        const rowKey=item.groupId==='pinned'?`${sqId}__pinned`:sqId;
        injected.add(sqId);
        out.push({
          type:'row',
          id:rowKey,
          cascadeId:sqId,
          isIndented:Boolean(item.isIndented),
          groupId:item.groupId,
          ...(item.folderId?{folderId:item.folderId}:{}),
          agyAside:true,
          agyParentId:item.cascadeId
        });
      }
    }
    if(archivedOnly){
      for(const [sqId,parentId] of Object.entries(snap.parentByChild)){
        if(injected.has(sqId))continue;
        const sqSum=summaries[sqId];
        const isArch=btwArchivedSet.has(sqId)||Boolean(sqSum?.annotations?.archived);
        if(!isArch)continue;
        out.push({
          type:'row',
          id:sqId,
          cascadeId:sqId,
          isIndented:false,
          groupId:'standalone',
          agyAside:true,
          agyParentId:parentId
        });
      }
    }
    return out;
  }
  function setBtwSubtree(enabled){
    const next=enabled===true;
    const changed=btwSubtreeEnabled!==next;
    btwSubtreeEnabled=next;
    syncSidebarHooks();
    if(changed)refreshSidebarList();
  }
  function setBtwPersistenceHooks(hooks=null){
    btwPersistenceHooks=hooks&&typeof hooks==='object'?hooks:null;
  }
  function setBtwTreeState({foldedIds,detachedIds,archivedIds,deletedIds,btwMeta}={}){
    let changed=false;
    if(Array.isArray(foldedIds)){
      const nextFolded=new Set(foldedIds.filter(validCascadeId));
      if(nextFolded.size!==btwFoldedSet.size||[...nextFolded].some(id=>!btwFoldedSet.has(id))){
        btwFoldedSet=nextFolded;
        changed=true;
      }
    }
    if(Array.isArray(detachedIds)){
      const nextDetached=new Set(detachedIds.filter(validCascadeId));
      if(nextDetached.size!==btwDetachedSet.size||[...nextDetached].some(id=>!btwDetachedSet.has(id))){
        btwDetachedSet=nextDetached;
        changed=true;
      }
    }
    if(Array.isArray(deletedIds)){
      const nextDeleted=new Set(deletedIds.filter(validCascadeId));
      if(nextDeleted.size!==btwDeletedSet.size||[...nextDeleted].some(id=>!btwDeletedSet.has(id))){
        btwDeletedSet=nextDeleted;
        for(const id of btwDeletedSet){
          delete btwDiskMeta[id];
          syncedBtwSummarySig.delete(id);
        }
        changed=true;
      }
    }
    if(Array.isArray(archivedIds)){
      const nextArchived=new Set(archivedIds.filter(id=>validCascadeId(id)&&!btwDeletedSet.has(id)));
      if(nextArchived.size!==btwArchivedSet.size||[...nextArchived].some(id=>!btwArchivedSet.has(id))){
        for(const id of new Set([...btwArchivedSet,...nextArchived]))syncedBtwSummarySig.delete(id);
        btwArchivedSet=nextArchived;
        changed=true;
      }
    }
    if(btwMeta&&typeof btwMeta==='object'){
      const filtered={};
      for(const [k,v] of Object.entries(btwMeta)){
        if(!btwDeletedSet.has(k)&&!btwDetachedSet.has(k))filtered[k]=v;
      }
      btwDiskMeta={...btwDiskMeta,...filtered};
      changed=true;
    }
    if(changed&&btwSubtreeEnabled){
      hydrateBtwSummaries();
      refreshSidebarList();
    }
  }
  async function archiveBtwConversation(sqId,archived=true){
    if(!validCascadeId(sqId))throw new Error('无效的侧边对话 ID');
    const nextArch=Boolean(archived);
    const snap=btwTreeSnapshot();
    const ownerId=snap.parentByChild[sqId]||'';
    if(nextArch)btwArchivedSet.add(sqId);
    else btwArchivedSet.delete(sqId);
    syncedBtwSummarySig.delete(sqId);
    hydrateBtwSummaries();
    if(nextArch&&activeRouteCascadeId()===sqId){
      const r=router();
      if(ownerId)activateConversationPane(ownerId);
      else if(typeof r?.navigate==='function')await r.navigate({to:'/'}).catch(()=>{});
    }
    refreshSidebarList();
    return {ok:true,conversationId:sqId,archived:nextArch,parentId:ownerId};
  }
  async function deleteBtwConversation(sqId,parentId=''){
    if(!validCascadeId(sqId))throw new Error('无效的侧边对话 ID');
    const st=store();
    const summaries=st?.getState?.()?.trajectorySummaries?.summaries||{};
    const snap=btwTreeSnapshot();
    const ownerId=parentId||snap.parentByChild[sqId]||btwDiskMeta[sqId]?.parentId||'';
    btwDeletedSet.add(sqId);
    btwArchivedSet.delete(sqId);
    delete btwDiskMeta[sqId];
    syncedBtwSummarySig.delete(sqId);
    st?.dispatch?.({type:'trajectorySummaries/applyOptimisticDelete',payload:{cascadeId:sqId}});
    if(ownerId&&st?.dispatch){
      const rmReq=`agy-del-sq-${Date.now().toString(36)}`;
      st.dispatch({type:'trajectorySummaries/applyOptimisticAnnotationBatch',payload:{cascadeIds:[ownerId],annotations:{removeSideQuestionCascadeId:sqId},requestId:rmReq}});
      st.dispatch({type:'trajectorySummaries/settleOptimisticAnnotationBatch',payload:{cascadeIds:[ownerId],requestId:rmReq}});
      try{
        const svc=service();
        const curIds=summaries[ownerId]?.annotations?.sideQuestionCascadeIds;
        if(Array.isArray(curIds)&&typeof svc?.updateConversationAnnotations==='function'){
          const remaining=curIds.filter(x=>x!==sqId);
          const ann=typeof YF==='object'&&YF?.ConversationAnnotationsSchema&&typeof Wb==='function'
            ?Wb(YF.ConversationAnnotationsSchema,{sideQuestionCascadeIds:remaining})
            :{sideQuestionCascadeIds:remaining};
          await svc.updateConversationAnnotations([ownerId],ann,true).catch(()=>{});
        }
      }catch{}
    }
    try{
      const svc=service();
      if(typeof svc?.deleteCascadeTrajectory==='function'){
        await svc.deleteCascadeTrajectory(sqId).catch(()=>{});
      }else if(typeof svc?.deleteSummary==='function'){
        await svc.deleteSummary({cascadeId:sqId}).catch(()=>{});
      }
    }catch{}
    if(activeRouteCascadeId()===sqId){
      const r=router();
      if(ownerId)activateConversationPane(ownerId);
      else if(typeof r?.navigate==='function')await r.navigate({to:'/'}).catch(()=>{});
    }
    refreshSidebarList();
    return {ok:true,conversationId:sqId,parentId:ownerId};
  }
  function syncSidebarHooks(){
    const itemsName=hookNames.sidebarItems;
    if(itemsName&&typeof globalThis[itemsName]==='function'){
      originalSidebarItems ||= globalThis[itemsName];
      wrappedSidebarItems ||= function(args){
        if(runtimeEnabled&&args&&!args.archivedOnly&&args.groupBy!=='none'){
          sidebarProjectCounts.clear();
          const snap=btwSubtreeEnabled?btwTreeSnapshot():null;
          const summaries=snap?store()?.getState?.()?.trajectorySummaries?.summaries||{}:{};
          const countGroupItems=list=>{
            if(!Array.isArray(list))return 0;
            let n=0;
            for(const it of list){
              n+=1;
              const kids=it?.cascadeId&&snap?.childrenByParent?.[it.cascadeId];
              if(Array.isArray(kids)){
                for(const sqId of kids){
                  if(!btwArchivedSet.has(sqId)&&!summaries[sqId]?.annotations?.archived)n+=1;
                }
              }
            }
            return n;
          };
          for(const g of [...(args.groups||[]),...(args.pinnedWorkspaces||[])]){
            if(g?.id&&g.id!=='standalone')sidebarProjectCounts.set(g.id,countGroupItems(g.items));
          }
          sidebarLoosePinnedCount=Array.isArray(args.sortedPinnedIds)?args.sortedPinnedIds.length:0;
        }
        const effectiveLimit=sidebarForceExpandAll&&!args?.archivedOnly?-1:sidebarProjectLimit;
        let res;
        if(!runtimeEnabled||effectiveLimit===0||!args||args.groupBy==='none'||!Array.isArray(args.groups)){
          res=originalSidebarItems(args);
        }else{
          const origFlags=args.onlyShowFirstFewConvos||{};
          const allExpanded={...origFlags};
          for(const g of [...args.groups,...(args.pinnedWorkspaces||[])])if(g?.id&&g.id!=='standalone')allExpanded[g.id]=false;
          const full=originalSidebarItems({...args,onlyShowFirstFewConvos:allExpanded});
          const totals=new Map();
          for(const g of args.groups)if(g?.id&&g.id!=='standalone')totals.set(g.id,Array.isArray(g.items)?g.items.length:0);
          if(!Array.isArray(full))res=full;
          else if(effectiveLimit===-1){
            const pinnedById=new Map((args.pinnedWorkspaces||[]).filter(w=>w?.id).map(w=>[w.id,w]));
            const expandedOut=[],seenPinnedRows=new Set();
            for(const item of full){
              if(item?.type==='row'&&item.cascadeId&&item.folderId)seenPinnedRows.add(`${item.folderId}:${item.cascadeId}`);
            }
            for(const item of full){
              if(item?.type==='show-more'&&totals.has(item.groupId))continue;
              if(sidebarForceExpandAll&&item?.type==='show-more'&&pinnedById.has(item.groupId)){
                const pw=pinnedById.get(item.groupId);
                for(const it of pw.items||[]){
                  if(!it?.cascadeId||seenPinnedRows.has(`${pw.id}:${it.cascadeId}`))continue;
                  seenPinnedRows.add(`${pw.id}:${it.cascadeId}`);
                  expandedOut.push({type:'row',id:it.cascadeId,cascadeId:it.cascadeId,isIndented:true,groupId:pw.id,folderId:pw.id});
                }
                continue;
              }
              expandedOut.push(item);
            }
            res=expandedOut;
          }else{
            const out=[],seen=new Map();
            for(let i=0;i<full.length;i++){
              const item=full[i];
              if(item?.type==='show-more'&&totals.has(item.groupId))continue;
              if(item?.type==='row'&&item.isIndented&&totals.has(item.groupId)){
                const gid=item.groupId,total=totals.get(gid),collapsed=origFlags[gid]??true;
                const idx=seen.get(gid)||0;seen.set(gid,idx+1);
                if(!collapsed||idx<effectiveLimit)out.push(item);
                const nextItem=full[i+1];
                const isLastOfGroup=!nextItem||nextItem.type!=='row'||!nextItem.isIndented||nextItem.groupId!==gid;
                if(isLastOfGroup&&total>effectiveLimit){
                  out.push({type:'show-more',id:`show-more-${gid}`,label:collapsed?`See all (${total})`:'See less',groupId:gid,isIndented:true});
                }
                continue;
              }
              out.push(item);
            }
            res=out;
          }
        }
        const pinnedOrdered=runtimeEnabled&&sidebarProjectPinEnabled?reorderPinnedSectionItems(res):res;
        let forceOpened=pinnedOrdered;
        if(runtimeEnabled&&!args?.archivedOnly&&(sidebarForceExpandAll||sidebarExpandedProjects.size>0)&&Array.isArray(pinnedOrdered)){
          const groupMeta=new Map();
          for(const g of args?.groups||[]){
            if(g?.id&&g.id!=='standalone')groupMeta.set(g.id,{items:Array.isArray(g.items)?g.items:[],pinned:false});
          }
          for(const w of args?.pinnedWorkspaces||[]){
            if(w?.id)groupMeta.set(w.id,{items:Array.isArray(w.items)?w.items:[],pinned:true});
          }
          const outOpen=[];
          for(let i=0;i<pinnedOrdered.length;i++){
            const item=pinnedOrdered[i];
            if(item?.type==='header'||item?.type==='project-header'){
              const rawId=typeof item.projectId==='string'&&item.projectId?item.projectId:(typeof item.id==='string'?item.id:'');
              const pid=rawId.startsWith('header-')?rawId.slice(7):rawId;
              const meta=pid?groupMeta.get(pid):null;
              const shouldExpand=Boolean(meta&&(sidebarForceExpandAll||sidebarExpandedProjects.has(pid))&&!sidebarCollapsedProjects.has(pid));
              if(shouldExpand){
                outOpen.push({...item,isCollapsed:false});
                const existingIds=new Set();
                for(let j=i+1;j<pinnedOrdered.length;j++){
                  const nxt=pinnedOrdered[j];
                  if(!nxt||nxt.type==='header'||nxt.type==='project-header'||nxt.type==='section-header'||nxt.type==='spacer')break;
                  if(nxt.type==='row'&&nxt.cascadeId)existingIds.add(nxt.cascadeId);
                }
                if(existingIds.size===0&&meta.items.length>0){
                  for(const it of meta.items){
                    if(!it?.cascadeId)continue;
                    outOpen.push({
                      type:'row',
                      id:it.cascadeId,
                      cascadeId:it.cascadeId,
                      isIndented:true,
                      groupId:pid,
                      ...(meta.pinned?{folderId:pid}:{})
                    });
                  }
                }
                continue;
              }
            }
            outOpen.push(item);
          }
          forceOpened=outOpen;
        }
        const withBtw=runtimeEnabled&&btwSubtreeEnabled?injectBtwChildRows(forceOpened,args):forceOpened;
        if(runtimeEnabled&&!args?.archivedOnly&&sidebarCollapsedProjects.size>0&&Array.isArray(withBtw)){
          const collapsedOut=[];
          let curHeaderPid='';
          for(const item of withBtw){
            if(item?.type==='section-header'||item?.type==='spacer'){
              curHeaderPid='';
              collapsedOut.push(item);
              continue;
            }
            if(item?.type==='header'||item?.type==='project-header'){
              const rawId=typeof item.projectId==='string'&&item.projectId?item.projectId:(typeof item.id==='string'?item.id:'');
              const pid=rawId.startsWith('header-')?rawId.slice(7):rawId;
              curHeaderPid=pid;
              collapsedOut.push(pid&&sidebarCollapsedProjects.has(pid)?{...item,isCollapsed:true}:item);
              continue;
            }
            if(item?.type==='row'||item?.type==='show-more'){
              const rowPid=item.folderId||(item.isIndented&&item.groupId&&item.groupId!=='pinned'&&item.groupId!=='standalone'?item.groupId:'')||(item.isIndented?curHeaderPid:'');
              if(rowPid&&sidebarCollapsedProjects.has(rowPid))continue;
            }
            collapsedOut.push(item);
          }
          return collapsedOut;
        }
        return withBtw;
      };
      globalThis[itemsName]=runtimeEnabled&&(sidebarProjectLimit!==0||sidebarProjectPinEnabled||btwSubtreeEnabled||sidebarDrawersEnabled||sidebarCollapsedProjects.size>0||sidebarExpandedProjects.size>0||sidebarForceExpandAll)?wrappedSidebarItems:originalSidebarItems;
    }
    const dataName=hookNames.sidebarData;
    if(dataName&&typeof globalThis[dataName]==='function'){
      originalSidebarData ||= globalThis[dataName];
      // No React hooks here: this hook is swapped in after the sidebar may have mounted, and extra hooks crash it (React #311 white screen).
      wrappedSidebarData ||= function(args){
        const pinned=runtimeEnabled&&sidebarProjectPinEnabled&&args&&args.includePinnedSection&&!args.archivedOnly&&(!Array.isArray(args.pinnedProjectIds)||args.pinnedProjectIds.length===0)?persistedSidebarValue('pinnedProjectIds'):null;
        if(Array.isArray(pinned)){
          const order=persistedSidebarValue('pinned_workspace_row_order');
          return originalSidebarData.call(this,{
            ...args,
            pinnedProjectIds:[...new Set(pinned.filter(id=>typeof id==='string'))],
            pinnedConversationProjectIds:args.pinnedConversationProjectIds??{},
            pinnedWorkspaceRowOrder:args.pinnedWorkspaceRowOrder??(order&&typeof order==='object'&&!Array.isArray(order)?order:{})
          });
        }
        return originalSidebarData.call(this,args);
      };
      globalThis[dataName]=runtimeEnabled&&sidebarProjectPinEnabled?wrappedSidebarData:originalSidebarData;
    }
    const headerName=hookNames.projectHeader;
    if(headerName&&typeof globalThis[headerName]==='function'){
      originalProjectHeader ||= globalThis[headerName];
      wrappedProjectHeader ||= function(props){
        const usePinnedIds=hookNames.pinnedProjectsHook?globalThis[hookNames.pinnedProjectsHook]:null;
        const useTogglePin=hookNames.togglePinProjectHook?globalThis[hookNames.togglePinProjectHook]:null;
        const pinnedPair=typeof usePinnedIds==='function'?usePinnedIds():null;
        const togglePin=typeof useTogglePin==='function'?useTogglePin():null;
        if(!runtimeEnabled||!sidebarProjectPinEnabled||!props?.projectId||props.onTogglePin||!Array.isArray(pinnedPair?.[0])||typeof togglePin!=='function'){
          return originalProjectHeader.call(this,props);
        }
        const isPinned=pinnedPair[0].includes(props.projectId);
        return originalProjectHeader.call(this,{
          ...props,
          isPinned,
          onTogglePin:togglePin,
          ...(isPinned&&!props.isPinned?{onPointerDown:undefined}:{})
        });
      };
      globalThis[headerName]=runtimeEnabled&&sidebarProjectPinEnabled?wrappedProjectHeader:originalProjectHeader;
    }
  }
  function setSidebarProjectLimit(limit){
    const next=[0,1,2,3,4,5,10,-1].includes(limit)?limit:0;
    const changed=sidebarProjectLimit!==next;
    sidebarProjectLimit=next;
    syncSidebarHooks();
    if(changed)refreshSidebarList();
  }
  function setSidebarProjectPin(enabled){
    const next=enabled===true;
    const changed=sidebarProjectPinEnabled!==next;
    sidebarProjectPinEnabled=next;
    syncSidebarHooks();
    if(changed)refreshSidebarList();
  }
  function setSidebarDrawers(enabled){
    const next=enabled===true;
    const changed=sidebarDrawersEnabled!==next;
    sidebarDrawersEnabled=next;
    if(!next){
      sidebarCollapsedProjects.clear();
      sidebarExpandedProjects.clear();
      sidebarForceExpandAll=false;
    }
    syncSidebarHooks();
    if(changed)refreshSidebarList();
  }
  function setSidebarFoldState({collapsedProjectIds,expandedProjectIds,expandAll}={}){
    let changed=false;
    if(Array.isArray(collapsedProjectIds)){
      const cleaned=new Set(collapsedProjectIds.map(x=>typeof x==='string'?x.trim():'').filter(Boolean));
      if(cleaned.size!==sidebarCollapsedProjects.size||[...cleaned].some(id=>!sidebarCollapsedProjects.has(id))){
        sidebarCollapsedProjects.clear();
        for(const id of cleaned)sidebarCollapsedProjects.add(id);
        changed=true;
      }
    }
    if(Array.isArray(expandedProjectIds)){
      const cleanedExp=new Set(expandedProjectIds.map(x=>typeof x==='string'?x.trim():'').filter(Boolean));
      if(cleanedExp.size!==sidebarExpandedProjects.size||[...cleanedExp].some(id=>!sidebarExpandedProjects.has(id))){
        sidebarExpandedProjects.clear();
        for(const id of cleanedExp)sidebarExpandedProjects.add(id);
        changed=true;
      }
    }
    if(typeof expandAll==='boolean'&&sidebarForceExpandAll!==expandAll){
      sidebarForceExpandAll=expandAll;
      changed=true;
    }
    syncSidebarHooks();
    if(changed)refreshSidebarList();
    return sidebarDrawerSnapshot();
  }
  function sidebarDrawerSnapshot(){
    return {
      projectIds:[...sidebarProjectCounts.keys()],
      countsByProject:Object.fromEntries(sidebarProjectCounts),
      loosePinnedCount:sidebarLoosePinnedCount,
      collapsedProjectIds:[...sidebarCollapsedProjects],
      expandedProjectIds:[...sidebarExpandedProjects],
      forceExpandAll:sidebarForceExpandAll
    };
  }
  function useConversationProjectPin(cascadeId){
    const usePinnedIds=hookNames.pinnedProjectsHook?globalThis[hookNames.pinnedProjectsHook]:null;
    const useTogglePin=hookNames.togglePinProjectHook?globalThis[hookNames.togglePinProjectHook]:null;
    if(typeof usePinnedIds!=='function'||typeof useTogglePin!=='function')return null;
    const pinnedPair=usePinnedIds();
    const togglePin=useTogglePin();
    if(!runtimeEnabled||!sidebarProjectPinEnabled||!cascadeId||!Array.isArray(pinnedPair?.[0])||typeof togglePin!=='function')return null;
    const summary=store()?.getState?.()?.trajectorySummaries?.summaries?.[cascadeId];
    const projectId=String(summary?.trajectoryMetadata?.projectId||summary?.projectId||'').trim();
    if(!projectId||projectId==='outside-of-project')return null;
    return {projectId,pinned:pinnedPair[0].includes(projectId),toggle:()=>togglePin(projectId)};
  }
  function setEnabled(enabled){const prev=runtimeEnabled;runtimeEnabled=enabled!==false;if(!runtimeEnabled){cancelEdit();suspendedEdits.clear();}globalThis.__agyInlineImages?.setEnabled?.(runtimeEnabled&&inlineImagesEnabled);setStageUpdates(stageUpdatesEnabled);syncSidebarHooks();if(prev!==runtimeEnabled)refreshSidebarList();}
  function setStageUpdates(enabled){
    stageUpdatesEnabled=enabled===true;installRequestOverrides();
    if(typeof globalThis[hookNames.segment]==='function'){
      originalSegmentRender ||= globalThis[hookNames.segment];
      stageSegmentRender ||= function(...args){
        const result=originalSegmentRender(...args);
        if(!runtimeEnabled||!stageUpdatesEnabled||result?.body?.type!=='collapsible')return result;
        const groups=result.body.content?.groups||[];
        const isUpdate=g=>g.type==='step'&&g.step?.step?.case==='plannerResponse'&&g.step.step.value?.response?.trim();
        const leading=result.leadingSteps||[],updates=leading.filter(isUpdate);
        if(!updates.length&&!groups.some(isUpdate))return result;
        // While running, retain native text/tool order without the outer fold.
        // On completion, move the leading updates into that fold as well.
        // The native tail contains the final answer and stays outside it.
        const active=result.body.isActive||args[0]?.isRunning&&args[0]?.isLastTurn&&args[0]?.segment?.isLatest;
        if(active)return{...result,body:{type:'inline',content:result.body.content}};
        return{...result,leadingSteps:leading.filter(g=>!isUpdate(g)),body:{...result.body,
          defaultExpanded:false,isActive:false,triggerVisible:true,
          content:{...result.body.content,groups:[...updates,...groups]}}};
      };
      globalThis[hookNames.segment]=runtimeEnabled&&stageUpdatesEnabled?stageSegmentRender:originalSegmentRender;
    }
  }
  function installPage(component) {
    const r=router(); if (!r || typeof VD!=='function') return false;
    const onPowertools=typeof location!=='undefined'&&location.pathname==='/powertools';
    const existing=r.routesById?.['/manager-layout/manager-landing-layout/powertools'];
    if (existing) {
      existing.update({component});
      if(onPowertools)void r.navigate({to:'/customizations',replace:true}).then(()=>r.navigate({to:'/powertools',replace:true}));
      return true;
    }
    if(!onPowertools&&(r.state?.isLoading||r.state?.status==='pending'||r.state?.pendingMatches?.length))return false;
    const parent=r.routesById?.['/manager-layout/manager-landing-layout'];
    if (!parent) return false;
    const pending=parent.children.find(route=>route.options.path==='/powertools');
    if(pending)pending.update({component});else parent.addChildren([...parent.children,VD({getParentRoute:()=>parent,path:'/powertools',component})]);
    r.routeTree = null;
    r.update({routeTree:r.options.routeTree});
    if(onPowertools||(Array.isArray(r.state?.matches)&&!r.state.matches.length))void r.load();
    return true;
  }
  // The reply after the last tool call is the final answer; earlier planner text is progress chatter.
  function finalResponseFromSteps(steps) {
    let trailing = [], lastText = '';
    for (const item of Array.isArray(steps) ? steps : []) {
      const c = item?.step?.case, v = item?.step?.value;
      if (!c || ['userInput', 'systemMessage', 'checkpoint', 'ephemeralMessage'].includes(c)) continue;
      const text = String(c === 'plannerResponse' ? (v?.modifiedResponse || v?.response || '') : c === 'notifyUser' ? (v?.message || '') : '').trim();
      if (text) lastText = text;
      const resets = c === 'plannerResponse' ? Boolean(v?.toolCalls?.length) : c !== 'notifyUser';
      if (resets) trailing = [];
      else if (text) trailing.push(text);
    }
    return (trailing.length ? trailing.join('\n\n') : lastText).trim();
  }
  function finalResponseText(element) {
    for (let node = fiber(element); node; node = node.return) {
      const steps = node.memoizedProps?.steps;
      if (Array.isArray(steps) && steps.length) return finalResponseFromSteps(steps);
    }
    return '';
  }
  function userMessage(element) {
    for (let node = fiber(element); node; node = node.return) {
      const props = node.memoizedProps;
      if (props?.step?.items && props.metadata && props.cascadeId) return props;
    }
    return null;
  }
  function navigateTurn(turn) {
    const source=document.querySelector('[data-testid="user-input-step"],[data-testid="agent-response"]');
    const nav=providers(source).find(p=>typeof p.value?.jumpTo==='function'&&Array.isArray(p.value.turns))?.value;
    const index=nav?.turns.findIndex(item=>item.startStepIndex===turn.stepIndexStart)??-1;
    if(index>=0){nav.jumpTo(index);return true;}
    for(const element of document.querySelectorAll('[data-testid="user-input-step"]')){
      const message=userMessage(element);
      if(message&&HU(message.metadata)===turn.stepIndexStart){element.scrollIntoView({behavior:'smooth',block:'start'});return true;}
    }
    return false;
  }
  function replaceText(items, text) {
    let inserted = false;
    const result = stripHiddenTailItems(items || []).flatMap(item => {
      if (item.chunk?.case !== 'text') return [item];
      if (inserted) return [];
      inserted = true;
      return [{ ...item, chunk: { case: 'text', value: text } }];
    });
    if (!inserted) result.unshift({ chunk: { case: 'text', value: text } });
    return result;
  }
  async function editAndResend(element, text) {
    if (!text.trim()) throw new Error('请输入消息');
    const message = userMessage(element);
    const context = providers(element).find(p => typeof p.value?.sendMessage === 'function' && p.value?.stepHandler)?.value;
    if (!message || !context?.stepHandler?.revertToIndex) throw new Error('当前消息不支持编辑');
    const stepIndex = HU(message.metadata);
    const items = replaceText(message.step.items, text);
    let reverted = false;
    try {
      // This option explicitly preserves workspace files.
      await context.stepHandler.revertToIndex(message.cascadeId, stepIndex - 1, { conversationOnly: true });
      reverted = true;
      await context.sendMessage({ type: 1, cascadeId: message.cascadeId, items, media: message.step.media || [], resend: 'edit',
        commentOverrides: { artifactComments: message.step.artifactComments || [], fileDiffComments: message.step.fileDiffComments || [], fileComments: message.step.fileComments || [] } });
      return { conversationId: message.cascadeId, replacedStepIndex: stepIndex };
    } catch (error) {
      if (reverted) {
        const box = context.inputBoxRef?.current;
        const editor = box?.lexicalRef?.current;
        if (editor && typeof IJ === 'function' && typeof LN === 'function') {
          editor.setEditorState(IJ(editor, LN(items)));
          box.setMediaAttachments?.(message.step.media || []);
        }
      }
      throw error;
    }
  }
  async function forkPoint(conversationId, stepIndex) {
    if (stepIndex === -1) return -1;
    const data = await service().getCascadeTrajectory({ cascadeId: conversationId });
    const steps = data.trajectory.steps;
    const next = steps.find(step => HU(step.metadata) > stepIndex && step.step?.case === 'userInput');
    return next ? HU(next.metadata) - 1 : -1;
  }
  function nextBranchTitle(sourceTitle, existingTitles = []) {
    const base = String(sourceTitle || '').trim().replace(/\s*\(\d+\)$/, '').trim() || '分支会话';
    const taken = new Set((existingTitles || []).map(item => String(item || '').trim()).filter(Boolean));
    let index = 1;
    while (taken.has(`${base} (${index})`)) index++;
    return `${base} (${index})`;
  }
  async function renameForkedConversation(sourceId, newId, fallbackTitle = '') {
    if (!sourceId || !newId || sourceId === newId) return null;
    const svc = service();
    if (typeof svc.updateConversationAnnotations !== 'function') return null;
    const map = store()?.getState()?.trajectorySummaries?.summaries || {};
    const sourceEntry = map[sourceId];
    const domSourceTitle = typeof document !== 'undefined'
      ? document.querySelector?.(`a[href="/c/${sourceId}"],a[href^="/c/${sourceId}?"]`)?.textContent?.trim()
      : '';
    const sourceTitle = (sourceEntry?.annotations?.title || sourceEntry?.summary || domSourceTitle || fallbackTitle || '').trim();
    const summaryTitles = Object.values(map).map(entry => (entry?.annotations?.title || entry?.summary || '').trim());
    const domTitles = typeof document !== 'undefined'
      ? [...(document.querySelectorAll?.('a[href^="/c/"]') || [])].map(el => el.textContent?.trim())
      : [];
    const title = nextBranchTitle(sourceTitle, [...summaryTitles, ...domTitles]);
    const annotations = typeof YF === 'object' && YF?.ConversationAnnotationsSchema && typeof Wb === 'function'
      ? Wb(YF.ConversationAnnotationsSchema, { title })
      : { title };
    const apply = () => svc.updateConversationAnnotations([newId], annotations, true);
    try { await apply(); } catch {}
    if (typeof setTimeout === 'function') setTimeout(() => { void Promise.resolve(apply()).catch(() => {}); }, 450);
    return title;
  }
  function isSubagentForkError(error) {
    return /invoked subagents/i.test(String(error?.message || error || ''));
  }
  async function forkViaSideQuestion(conversationId, targetStepIndex = -1) {
    const svc = service();
    if (typeof svc.startCascade !== 'function' || typeof svc.forkConversation !== 'function') {
      throw new Error('Side question fork promotion is unavailable');
    }
    const sqId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
    const baseTrajectoryIdentifier = typeof I === 'object' && I?.BaseTrajectoryIdentifierSchema && typeof Wb === 'function'
      ? Wb(I.BaseTrajectoryIdentifierSchema, { identifier: { case: 'cascadeId', value: conversationId } })
      : { identifier: { case: 'cascadeId', value: conversationId } };
    let started = false;
    try {
      await svc.startCascade({
        cascadeId: sqId,
        trajectoryType: 22,
        source: 1,
        baseTrajectoryIdentifier
      });
      started = true;
      return await svc.forkConversation({
        sourceCascadeId: sqId,
        forkAtStepIndex: targetStepIndex,
        targetForkWorkspace: 1
      });
    } finally {
      if (started && typeof svc.deleteCascadeTrajectory === 'function') {
        try { await svc.deleteCascadeTrajectory(sqId); } catch {}
      }
    }
  }
  async function fork(conversationId, stepIndex = -1, { exact = false, autoRename = true, allowSideQuestionFallback = true } = {}) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(conversationId || '') || !Number.isInteger(stepIndex) || stepIndex < -1) throw new Error('Invalid fork point');
    if (!exact) stepIndex = await forkPoint(conversationId, stepIndex);
    const svc = service();
    let response, promotedViaSideQuestion = false;
    try {
      response = await svc.forkConversation({ sourceCascadeId: conversationId, forkAtStepIndex: stepIndex, targetForkWorkspace: 1 });
    } catch (error) {
      if (!allowSideQuestionFallback || !isSubagentForkError(error) || typeof svc.startCascade !== 'function') throw error;
      response = await forkViaSideQuestion(conversationId, stepIndex);
      promotedViaSideQuestion = true;
    }
    if (!response?.newCascadeId) throw new Error('Antigravity returned no forked conversation');
    if (autoRename) await renameForkedConversation(conversationId, response.newCascadeId);
    return { conversationId: response.newCascadeId, projectId: response.newProjectId || '', forkedAtStepIndex: response.forkedAtStepIndex, warnings: response.warnings || [], promotedViaSideQuestion };
  }
  async function hydrateMedia(media,stepHandler){
    return (await Promise.all((media||[]).map(async item=>{
      if(item?.uri&&!(item.payload?.case==='inlineData'&&item.payload.value?.length>0)){
        const url=stepHandler?.resolveArtifactUrl?.(item.uri);
        if(url&&typeof fetch==='function'){
          try{const res=await fetch(url);if(res.ok){const bytes=new Uint8Array(await res.arrayBuffer());return{...item,uri:'',payload:{case:'inlineData',value:bytes}};}}catch{}
        }
      }
      return item;
    }))).filter(Boolean);
  }
  const suspendedEdits=new Map();
  function snapshotEditorState(editor){
    const state=editor?.getEditorState?.();
    let json=null;
    try{const raw=state?.toJSON?.();if(raw&&typeof raw==='object')json=JSON.stringify(raw);}catch{}
    return{state,json};
  }
  function applyEditorSnapshot(editor,snapshot){
    if(!editor?.setEditorState||!snapshot)return;
    try{
      if(snapshot.json&&typeof IJ==='function'){editor.setEditorState(IJ(editor,snapshot.json));return;}
    }catch{}
    try{if(snapshot.state)editor.setEditorState(snapshot.state);}catch{}
  }
  function restoreComposerHome(record){
    if(!record)return;
    try{
      if(record.inputBox&&record.homeParent&&record.homeParent.isConnected!==false){
        const refNode=record.homeNext?.parentNode===record.homeParent?record.homeNext:null;
        if(record.inputBox.parentNode!==record.homeParent||record.inputBox.nextSibling!==refNode){
          record.homeParent.insertBefore(record.inputBox,refNode);
        }
      }
      record.inlineHost?.remove?.();
      record.element?.removeAttribute?.('data-agy-editing-target');
    }catch{}
  }
  // The client's own "Send message" setting (Enter or Cmd/Ctrl+Enter), read from its app storage.
  let sendShortcut='enter';
  function refreshSendShortcut(){
    try{void Promise.resolve(globalThis.nativeStorage?.getItems?.()).then(items=>{sendShortcut=items?.sendMessageShortcut==='modEnter'?'modEnter':'enter';}).catch(()=>{});}catch{}
  }
  function isSendKey(event){
    if(event.key!=='Enter'||event.shiftKey||event.altKey||event.isComposing||event.keyCode===229)return false;
    const mod=Boolean(event.metaKey||event.ctrlKey);
    return sendShortcut==='modEnter'?mod:!mod;
  }
  function editDraftSnapshots(){
    return [pendingEdit?.savedSnapshot,...[...suspendedEdits.values()].flatMap(edit=>[edit.savedSnapshot,edit.editSnapshot])].filter(Boolean);
  }
  function restoreFailedEditDraft(edit, items, media){
    try{
      const draft=globalThis.__agyLongPaste?.editorItems?.(edit.editor)||[];
      const divider=draft.length?[{chunk:{case:'text',value:'\n\n---\n[编辑重发失败，以下内容尚未发送]\n'}}]:[];
      edit.editor.setEditorState(IJ(edit.editor,LN([...draft,...divider,...items])));
      const restored=[...(edit.savedMedia||[])];
      for(const item of media)if(!restored.includes(item))restored.push(item);
      edit.box?.setMediaAttachments?.(restored);
    }catch{}
  }
  function inlineEditText(edit){

    try{
      const collect=node=>{
        if(!node||typeof node!=='object')return '';
        const paste=globalThis.__agyLongPaste?.originalForNode?.(node);
        if(paste!=null)return paste;
        const inlineNum=globalThis.__agyInlineImages?.parseMentionNodeInlineNumber?.(node);
        if(inlineNum)return `[Image #${inlineNum}]`;
        if(node.type==='linebreak')return '\n';
        if(typeof node.text==='string')return node.text;
        return Array.isArray(node.children)?node.children.map(collect).join(node.type==='root'?'\n':''):'';
      };
      const root=edit.editor?.getEditorState?.()?.toJSON?.()?.root;
      let hasPastedText=false;
      const findPaste=node=>{if(!node||typeof node!=='object')return;if(globalThis.__agyLongPaste?.originalForNode?.(node)!=null)hasPastedText=true;for(const child of node.children||[])findPaste(child);};
      findPaste(root);
      const text=collect(root);
      if(text)return hasPastedText?text:text.trim();
    }catch{}
    const ce=edit.inlineHost?.querySelector?.('[contenteditable="true"]');
    return String(ce?.innerText??ce?.textContent??'').trim();
  }
  // A conversation restored before our hook loaded keeps the original send closure, so the edit
  // never reaches wrappedSend and lands at the bottom. Revert and resend here instead.
  async function submitPendingEditDirectly(edit){
    if(!edit||pendingEdit!==edit||edit.submitting||typeof edit.sendMessage!=='function')return false;
    edit.submitting=true;
    let longPaste,text,reverted=false;
    try{
      const snapshot=snapshotEditorState(edit.editor);
      text=inlineEditText(edit);
      const rawMedia=[...(edit.box?.getMediaAttachments?.()||[])];
      const editorItems=globalThis.__agyLongPaste?.editorItems?.(edit.editor);
      if(!text&&!rawMedia.length&&!editorItems)return false;
      const sourceItems=editorItems||replaceText(edit.messageItems||[],text);
      const prepared=runtimeEnabled&&inlineImagesEnabled
        ?globalThis.__agyInlineImages?.prepareOutgoingPayload?.({cascadeId:edit.cascadeId,items:sourceItems,media:rawMedia})
        :null;
      let items=prepared?.payload?.items||sourceItems;
      let media=prepared?.payload?.media||rawMedia;
      longPaste=globalThis.__agyLongPaste?.prepareOutgoingPayload?.({cascadeId:edit.cascadeId,items,media},edit.box);
      if(longPaste){
        const built=await longPaste.build(()=>pendingEdit===edit);
        if(pendingEdit!==edit||snapshotEditorState(edit.editor).json!==snapshot.json)return false;
        ({items,media}=built);
      }
      await cancelInvocation(edit.cascadeId);
      if(pendingEdit!==edit)return false;
      edit.rewinding=true;
      await edit.stepHandler.revertToIndex(edit.cascadeId,edit.stepIndex-1,{conversationOnly:true});
      reverted=true;
      if(pendingEdit===edit)finishEdit(edit,true);
      else if(getSuspendedEdit(edit.cascadeId)?.source===edit)clearSuspendedEdits(edit.cascadeId);
      await edit.sendMessage({type:1,cascadeId:edit.cascadeId,items,media,resend:'edit',commentOverrides:edit.comments});
      globalThis.__agyInlineImages?.onMessageSent?.(edit.cascadeId);
      longPaste?.commit?.();
      return true;
    }catch(error){
      if(reverted)restoreFailedEditDraft(edit,items,media);
      if(longPaste)longPaste.recover();
      else if(text)globalThis.__agyLongPaste?.recoverSendFailure?.(text);
      throw error;
    }finally{edit.submitting=false;edit.rewinding=false;}
  }
  function mountInlineEdit({element,cascadeId,stepIndex,messageItems,chatCtx,optCtx,box,editor,inputBox,homeParent,homeNext,savedSnapshot,savedMedia,comments,label,cancelLabel}){
    refreshSendShortcut();
    let inlineHost=null;
    if(inputBox&&homeParent&&typeof document.createElement==='function'){
      inlineHost=document.createElement('div');
      inlineHost.dataset.agyEditorSlot='';
      inlineHost.dataset.testid='agy-inline-edit-host';
      inlineHost.className='w-full flex flex-col gap-1.5';
      const header=document.createElement('div');
      header.dataset.testid='agy-edit-banner';
      header.className='flex items-center justify-between gap-2 px-1 text-sm text-muted-foreground select-none';
      const title=document.createElement('span');
      title.className='truncate';
      title.textContent=label;
      const cancelButton=document.createElement('button');
      cancelButton.type='button';
      cancelButton.dataset.testid='agy-edit-cancel';
      cancelButton.className='shrink-0 px-2 py-0.5 rounded-md border border-border bg-card text-foreground hover:bg-secondary transition-colors cursor-pointer';
      cancelButton.textContent=cancelLabel;
      cancelButton.addEventListener('click',event=>{event.stopPropagation();cancelEdit();});
      header.append(title,cancelButton);
      inlineHost.append(header);
      inlineHost.addEventListener('keydown',event=>{
        if(event.key==='Escape'&&!event.defaultPrevented&&!document.querySelector?.('[role="listbox"],[role="menu"],[data-select-popup],[data-testid="agy-context-popup"],[data-testid="agy-stats-popup"]')){
          event.preventDefault();event.stopPropagation();cancelEdit();
        }
      });
      const takeOver=event=>{const edit=pendingEdit;event.preventDefault();event.stopImmediatePropagation?.();event.stopPropagation();void submitPendingEditDirectly(edit).catch(()=>{});};
      const ownsEdit=()=>pendingEdit?.inlineHost===inlineHost&&typeof pendingEdit.sendMessage==='function';
      inlineHost.addEventListener('keydown',event=>{
        if(ownsEdit()&&isSendKey(event)&&event.target?.closest?.('[contenteditable="true"]')&&!document.querySelector?.('[role="listbox"],[role="menu"],[data-select-popup]'))takeOver(event);
      },true);
      inlineHost.addEventListener('click',event=>{
        const send=event.target?.closest?.('[data-testid="send-button"]');
        if(ownsEdit()&&send&&!send.disabled)takeOver(event);
      },true);
      element.setAttribute?.('data-agy-editing-target','');
      if(element.prepend)element.prepend(inlineHost);else element.insertBefore?.(inlineHost,element.firstChild||null);
      inlineHost.append(inputBox);
    }
    pendingEdit={cascadeId,stepIndex,messageItems:Array.isArray(messageItems)?messageItems:[],element,box,editor,inputBox,homeParent,homeNext,inlineHost,stepHandler:chatCtx.stepHandler,sendMessage:typeof chatCtx.sendMessage==='function'?chatCtx.sendMessage.bind(chatCtx):null,optimistic:optCtx,savedEditorState:savedSnapshot?.state,savedSnapshot,savedMedia,comments,label,cancelLabel};
    installRequestOverrides(element);notifyEdit();
    editor.focus?.();(inlineHost||box.getInputCardElement?.())?.scrollIntoView?.({behavior:'smooth',block:'nearest'});
    return pendingEdit;
  }
  function suspendEdit(){
    if(!pendingEdit)return null;
    const current=pendingEdit;pendingEdit=null;
    const editSnapshot=snapshotEditorState(current.editor);
    const editMedia=[...(current.box?.getMediaAttachments?.()||[])];
    const record={
      cascadeId:current.cascadeId,
      source:current,
      stepIndex:current.stepIndex,
      editSnapshot,
      editMedia,
      savedSnapshot:current.savedSnapshot,
      savedMedia:current.savedMedia,
      comments:current.comments,
      label:current.label,
      cancelLabel:current.cancelLabel
    };
    suspendedEdits.set(current.cascadeId,record);
    restoreComposerHome(current);
    applyEditorSnapshot(current.editor,current.savedSnapshot);
    try{current.box?.setMediaAttachments?.(current.savedMedia||[]);}catch{}
    installRequestOverrides();notifyEdit();
    return record;
  }
  function getSuspendedEdit(cascadeId){return cascadeId?suspendedEdits.get(cascadeId)||null:null;}
  function clearSuspendedEdits(cascadeId){if(cascadeId)suspendedEdits.delete(cascadeId);else suspendedEdits.clear();}
  function cancelEdit({restoreDraft=true}={}){
    if(!pendingEdit||pendingEdit.rewinding)return false;
    return finishEdit(pendingEdit,restoreDraft);
  }
  function finishEdit(current,restoreDraft){
    pendingEdit=null;suspendedEdits.delete(current.cascadeId);restoreComposerHome(current);installRequestOverrides();
    if(restoreDraft){
      applyEditorSnapshot(current.editor,current.savedSnapshot);
      try{current.box?.setMediaAttachments?.(current.savedMedia||[]);}catch{}
    }
    notifyEdit();return true;
  }
  async function beginEdit(element,{label='正在编辑此条消息（发送后将从此处重新生成）',cancelLabel='取消'}={}){
    const message=userMessage(element);
    const list=providers(element);
    const chatCtx=list.find(p=>p.value?.stepHandler?.revertToIndex)?.value;
    const ibCtx=list.find(p=>p.value?.inputBoxRef&&typeof p.value?.getLexicalEditor==='function')?.value;
    const optCtx=list.find(p=>typeof p.value?.applyOptimisticRevert==='function')?.value;
    const box=ibCtx?.inputBoxRef?.current||chatCtx?.inputBoxRef?.current;
    const editor=box?.lexicalRef?.current||ibCtx?.getLexicalEditor?.();
    if(!message||!chatCtx?.stepHandler?.revertToIndex||!box||!editor||typeof IJ!=='function'||typeof LN!=='function')throw new Error('当前消息不支持编辑');
    const stepIndex=HU(message.metadata);
    const view=element.closest?.('[data-testid="conversation-view"]');
    const inputBox=view?.querySelector?.('[data-testid="agent-input-box"]')||box.getInputCardElement?.()?.closest?.('[data-testid="agent-input-box"]')||null;
    const sameConvo=pendingEdit?.cascadeId===message.cascadeId;
    const priorSuspended=!sameConvo?suspendedEdits.get(message.cascadeId):null;
    suspendedEdits.delete(message.cascadeId);
    const savedSnapshot=sameConvo?pendingEdit.savedSnapshot:priorSuspended?priorSuspended.savedSnapshot:snapshotEditorState(editor);
    const savedMedia=sameConvo?pendingEdit.savedMedia:priorSuspended?priorSuspended.savedMedia:[...(box.getMediaAttachments?.()||[])];
    const homeParent=sameConvo&&pendingEdit.homeParent?pendingEdit.homeParent:inputBox?.parentElement||null;
    const homeNext=sameConvo&&pendingEdit.homeParent?pendingEdit.homeNext:inputBox?.nextSibling||null;
    if(pendingEdit){
      if(pendingEdit.cascadeId!==message.cascadeId)suspendEdit();
      else{pendingEdit.inlineHost?.remove?.();pendingEdit.element?.removeAttribute?.('data-agy-editing-target');}
    }
    const cleanEditItems=stripHiddenTailItems(message.step.items||[]);
    editor.setEditorState(IJ(editor,LN(cleanEditItems)));
    const media=await hydrateMedia(message.step.media,chatCtx.stepHandler);
    box.setMediaAttachments?.(media);
    chatCtx.restoreReviewComments?.({cascadeId:message.cascadeId,comments:message.step});
    return mountInlineEdit({
      element,cascadeId:message.cascadeId,stepIndex,messageItems:cleanEditItems,chatCtx,optCtx,box,editor,inputBox,homeParent,homeNext,savedSnapshot,savedMedia,
      comments:{artifactComments:message.step.artifactComments||[],fileDiffComments:message.step.fileDiffComments||[],fileComments:message.step.fileComments||[]},
      label,cancelLabel
    });
  }
  function resumeEdit(element){
    if(pendingEdit||!element)return null;
    const message=userMessage(element);
    if(!message)return null;
    const suspended=suspendedEdits.get(message.cascadeId);
    if(!suspended||HU(message.metadata)!==suspended.stepIndex)return null;
    const list=providers(element);
    const chatCtx=list.find(p=>p.value?.stepHandler?.revertToIndex)?.value;
    const ibCtx=list.find(p=>p.value?.inputBoxRef&&typeof p.value?.getLexicalEditor==='function')?.value;
    const optCtx=list.find(p=>typeof p.value?.applyOptimisticRevert==='function')?.value;
    const box=ibCtx?.inputBoxRef?.current||chatCtx?.inputBoxRef?.current;
    const editor=box?.lexicalRef?.current||ibCtx?.getLexicalEditor?.();
    const view=element.closest?.('[data-testid="conversation-view"]');
    const inputBox=view?.querySelector?.('[data-testid="agent-input-box"]')||box?.getInputCardElement?.()?.closest?.('[data-testid="agent-input-box"]')||null;
    const homeParent=inputBox?.parentElement||null;
    const homeNext=inputBox?.nextSibling||null;
    if(!chatCtx?.stepHandler?.revertToIndex||!box||!editor||!inputBox||!homeParent)return null;
    suspendedEdits.delete(message.cascadeId);
    applyEditorSnapshot(editor,suspended.editSnapshot);
    try{box.setMediaAttachments?.(suspended.editMedia||[]);}catch{}
    return mountInlineEdit({
      element,cascadeId:suspended.cascadeId,stepIndex:suspended.stepIndex,messageItems:message.step.items||[],chatCtx,optCtx,box,editor,inputBox,homeParent,homeNext,
      savedSnapshot:suspended.savedSnapshot,savedMedia:suspended.savedMedia,comments:suspended.comments,
      label:suspended.label,cancelLabel:suspended.cancelLabel
    });
  }
  const validCascadeId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id);
  async function unarchiveConversations(ids) {
    const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(v => String(v || '').trim()).filter(validCascadeId))];
    if (!list.length) return { ok: true, count: 0, ids: [] };
    const snap = btwSubtreeEnabled ? btwTreeSnapshot() : { parentByChild: {} };
    const btwIds = list.filter(id => btwArchivedSet.has(id) || Boolean(snap.parentByChild?.[id]));
    const mainIds = list.filter(id => !btwIds.includes(id));
    for (const sqId of btwIds) {
      await archiveBtwConversation(sqId, false);
      await Promise.resolve(btwPersistenceHooks?.onArchiveAside?.(sqId, false)).catch(() => {});
    }
    if (!mainIds.length) return { ok: true, count: list.length, ids: list };
    await updateConversationAnnotations(mainIds, { archived: false });
    return { ok: true, count: list.length, ids: list };
  }
  async function updateConversationAnnotations(ids, patch) {
    if (!ids.length || !ids.every(validCascadeId)) throw new Error('会话 ID 无效');
    const svc = service();
    if (typeof svc.updateConversationAnnotations !== 'function') throw new Error('当前客户端不支持更新会话');
    const st = store();
    const requestId = `agy-annotation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    st?.dispatch?.({ type: 'trajectorySummaries/applyOptimisticAnnotationBatch', payload: { cascadeIds: ids, annotations: patch, requestId } });
    const annotations = typeof YF === 'object' && YF?.ConversationAnnotationsSchema && typeof Wb === 'function'
      ? Wb(YF.ConversationAnnotationsSchema, patch)
      : patch;
    try {
      await svc.updateConversationAnnotations(ids, annotations, true);
      st?.dispatch?.({ type: 'trajectorySummaries/settleOptimisticAnnotationBatch', payload: { cascadeIds: ids, requestId } });
      if (typeof setTimeout === 'function') {
        setTimeout(() => { st?.dispatch?.({ type: 'trajectorySummaries/dropOptimisticAnnotationBatch', payload: { cascadeIds: ids, requestId } }); }, 3000);
      }
    } catch (error) {
      st?.dispatch?.({ type: 'trajectorySummaries/dropOptimisticAnnotationBatch', payload: { cascadeIds: ids, requestId } });
      throw error;
    }
  }
  async function deleteConversations(ids, { onProgress } = {}) {
    const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(v => String(v || '').trim()).filter(validCascadeId))];
    if (!list.length) return { ok: true, deletedCount: 0, deletedIds: [], failed: [] };
    const st = store();
    const deletedIds = [];
    const failed = [];
    const isNotFound = err => err?.code === 5 || /not[\s_-]*found/i.test(String(err?.message || err || ''));
    const snap = btwSubtreeEnabled ? btwTreeSnapshot() : { parentByChild: {} };
    for (let i = 0; i < list.length; i++) {
      const id = list[i];
      const parentId = snap.parentByChild?.[id] || btwDiskMeta[id]?.parentId || '';
      if (parentId || btwArchivedSet.has(id)) {
        try {
          await deleteBtwConversation(id, parentId);
          await Promise.resolve(btwPersistenceHooks?.onDeleteAside?.(id, parentId)).catch(() => {});
          deletedIds.push(id);
        } catch (error) {
          failed.push({ id, message: String(error?.message || error || '') });
        }
        try { onProgress?.({ completed: i + 1, total: list.length, id }); } catch {}
        continue;
      }
      const svc = service();
      if (typeof svc.deleteCascadeTrajectory !== 'function' && typeof svc.deleteSummary !== 'function') {
        throw new Error('当前客户端不支持删除会话');
      }
      const prevSummary = st?.getState?.()?.trajectorySummaries?.summaries?.[id];
      st?.dispatch?.({ type: 'trajectorySummaries/applyOptimisticDelete', payload: { cascadeId: id } });
      try {
        if (typeof svc.deleteCascadeTrajectory === 'function') {
          try {
            await svc.deleteCascadeTrajectory(id);
          } catch (err) {
            if (isNotFound(err) && typeof svc.deleteSummary === 'function') {
              await svc.deleteSummary({ cascadeId: id }).catch(() => {});
            } else if (!isNotFound(err)) {
              throw err;
            }
          }
        } else {
          await svc.deleteSummary({ cascadeId: id });
        }
        deletedIds.push(id);
      } catch (error) {
        if (prevSummary) st?.dispatch?.({ type: 'trajectorySummaries/rollbackDelete', payload: { cascadeId: id, summary: prevSummary } });
        failed.push({ id, message: String(error?.message || error || '') });
      }
      try { onProgress?.({ completed: i + 1, total: list.length, id }); } catch {}
    }
    if (!deletedIds.length && failed.length) throw new Error(failed[0].message || '删除会话失败');
    return { ok: failed.length === 0, deletedCount: deletedIds.length, deletedIds, failed };
  }
  const customSidePanelEntries = new Map();
  function featureRegistry() {
    return providers(pageSource()).find(p => p.value?.getCache instanceof Map && typeof p.value?.get === 'function')?.value || null;
  }
  function refreshAuxSidePanel() {
    try {
      const target = typeof document !== 'undefined'
        ? (document.querySelector('[data-testid="side-panel-new-tab-view"]') || document.querySelector('[data-side-panel-strip]'))
        : null;
      for (let node = fiber(target); node; node = node.return) {
        if (typeof node.type !== 'function') continue;
        for (let h = node.memoizedState; h && typeof h === 'object'; h = h.next) {
          if (typeof h.memoizedState === 'number' && typeof h.queue?.dispatch === 'function') {
            const cur = h.memoizedState;
            h.queue.dispatch(cur + 1);
            setTimeout(() => { try { h.queue.dispatch(cur); } catch {} }, 0);
            return;
          }
        }
      }
    } catch { /* Best effort refresh. */ }
  }
  function setCustomSidePanel(key, descriptor, skipIfPresent = false) {
    if (!key) return false;
    const feat = featureRegistry();
    if (!feat) {
      if (!descriptor) customSidePanelEntries.delete(key);
      return false;
    }
    const current = feat.get('customSidePanels');
    if (!(current instanceof Map)) return false;
    if (descriptor && skipIfPresent && current.has(key)) return true;
    const entries = [...current.entries()].filter(([k]) => k !== key);
    if (descriptor) {
      entries.push([key, descriptor]);
      customSidePanelEntries.set(key, descriptor);
    } else {
      if (!current.has(key) && !customSidePanelEntries.has(key)) return true;
      customSidePanelEntries.delete(key);
    }
    feat.getCache.set('customSidePanels', new Map(entries));
    refreshAuxSidePanel();
    return true;
  }
  function clearCustomSidePanels() {
    if (!customSidePanelEntries.size) return;
    const feat = featureRegistry();
    const current = feat?.get?.('customSidePanels');
    if (feat && current instanceof Map) {
      const entries = [...current.entries()].filter(([k]) => !customSidePanelEntries.has(k));
      feat.getCache.set('customSidePanels', new Map(entries));
      refreshAuxSidePanel();
    }
    customSidePanelEntries.clear();
  }
  function openMaxSidecarPane() {
    if (typeof document === 'undefined') return false;
    const slotSel = '[data-testid="sidecar-iframe-slot"][data-sidecar-id="agy-max/inspector"],[data-testid="sidecar-iframe-slot"][data-sidecar-id="inspector"],[data-agy-max-aux-host]';
    const auxOpen = Boolean(document.querySelector('[data-side-panel-open="true"],[data-aux-pane-open="true"],[data-testid="toggle-aux-sidebar"][aria-expanded="true"]'));
    if (!auxOpen) toggleAuxPane();
    if (document.querySelector(`${slotSel}[data-visible="true"]`)) return true;
    const item = document.querySelector('[data-testid="plugins-submenu-item"][data-sidecar-id="agy-max/inspector"],[data-testid="plugins-submenu-item"][data-sidecar-id="inspector"]');
    if (item) { item.click?.(); return true; }
    const cid = activeRouteCascadeId();
    const st = store();
    const feat = featureRegistry();
    const ext = feat?.get?.('extensibility');
    const rawViews = ext?.provider?.getState?.()?.views || ext?.getViews?.() || [];
    const view = Array.isArray(rawViews) ? rawViews.find(v => v?.sidecarId === 'agy-max/inspector' || v?.sidecarId === 'inspector') : null;
    if (cid && st?.dispatch && view?.url) {
      const panelScope = { kind: 'cascadeId', cascadeId: cid };
      const content = { type: 'sidecarView', sidecarView: { sidecarId: view.sidecarId, path: view.path || '/', url: view.url, title: view.title || 'Antigravity Max' } };
      const tabId = `sidecar__${view.sidecarId}__${view.path || '/'}`;
      const slice = feat?.get?.('auxPaneComponent')?.redesignEnabled === true && st.getState?.()?.auxPane ? 'auxPane' : 'sidePanel';
      try {
        st.dispatch({ type: `${slice}/setContent`, payload: { panelScope, content, tabId, keepOpen: true } });
        st.dispatch({ type: `${slice}/setOpen`, payload: { panelScope, isOpen: true } });
        return true;
      } catch {}
    }
    return false;
  }
  function resolveActiveMainCascadeId(s) {
    const routeId = activeRouteCascadeId();
    if (routeId) return routeId;
    const root = s?.multiConvoLayout?.rootNode;
    if (root?.type === 'pane' && root.cascadeId) return root.cascadeId;
    if (root?.type === 'split' && Array.isArray(root.children)) {
      const focusedId = s?.multiConvoLayout?.focusedPaneId;
      const leaves = [];
      const walk = n => {
        if (!n) return;
        if (n.type === 'pane' && n.cascadeId) leaves.push(n);
        else if (Array.isArray(n.children)) n.children.forEach(walk);
      };
      walk(root);
      const hit = leaves.find(p => p.id === focusedId || p.cascadeId === focusedId) || leaves[0];
      if (hit?.cascadeId) return hit.cascadeId;
    }
    return s?.conversation?.convoState?.cascadeId || '';
  }
  function isBrowserSideTab(tab) {
    if (!tab || typeof tab !== 'object') return false;
    const id = String(tab.id || '');
    const cType = String(tab.content?.type || '');
    if (cType === 'sideQuestionView' || cType === 'sidecarView' || cType === 'fileView' || cType === 'terminalView') return false;
    if (id === 'agyFileTree' || (/^side_(?:question|panel)__/i.test(id) && !/^browser__/i.test(id))) return false;
    if (/^browser__/i.test(id)) return true;
    if (/browser|webview/i.test(cType)) return true;
    return Boolean(tab.content?.browserView || tab.content?.webviewBrowserView || tab.content?.webBrowserView || tab.content?.browser);
  }
  function latestAgentReplySnippet(cascadeId) {
    if (!cascadeId || typeof document === 'undefined') return '';
    try {
      const inputs = [...document.querySelectorAll('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]')];
      for (const el of inputs) {
        const st = providers(el).find(p => p.value?.cascadeContext)?.value?.cascadeContext?.state?.agentStateProvider?.getState?.();
        const steps = st?.conversationId === cascadeId ? st?.trajectorySlice?.stepsInSlice : null;
        if (Array.isArray(steps) && steps.length) {
          const text = finalResponseFromSteps(steps);
          if (text) return text.slice(0, 600);
        }
      }
      const domReplies = [...document.querySelectorAll('[data-testid="agent-response"]')];
      for (let i = domReplies.length - 1; i >= 0; i--) {
        const text = finalResponseText(domReplies[i]);
        if (text) return text.slice(0, 600);
      }
    } catch {}
    return '';
  }
  function browserPanelState() {
    const s = store()?.getState?.();
    const cascadeId = resolveActiveMainCascadeId(s);
    const sideViews = s?.sidePanelV2?.viewsByTreeKey || {};
    const openMap = s?.auxPane?.openByScope || {};
    const domAuxOpen = typeof document !== 'undefined' && Boolean(
      document.querySelector?.('[data-side-panel-open="true"],[data-aux-pane-open="true"],[data-testid="toggle-aux-sidebar"][aria-expanded="true"]')
    );
    const scopeCandidates = [];
    if (cascadeId) scopeCandidates.push(`cascadeId:${cascadeId}`);
    for (const k of Object.keys(sideViews)) {
      if (!scopeCandidates.includes(k)) scopeCandidates.push(k);
    }
    let matchedScope = '';
    let matchedView = null;
    let activeTab = null;
    let isOpen = false;
    for (const scopeKey of scopeCandidates) {
      const view = sideViews[scopeKey];
      if (!view || typeof view !== 'object') continue;
      if (openMap[scopeKey] === false || view.isOpen === false) continue;
      const tabs = Array.isArray(view.tabs) ? view.tabs : [];
      const cur = (view.activeTabId && tabs.find(t => t?.id === view.activeTabId)) || (tabs.length === 1 ? tabs[0] : null);
      if (!cur || !isBrowserSideTab(cur)) continue;
      const matchesCurrent = cascadeId ? scopeKey === `cascadeId:${cascadeId}` : true;
      const scopeOpen = openMap[scopeKey] === true || view.isOpen === true || (matchesCurrent && domAuxOpen);
      if (!scopeOpen) continue;
      matchedScope = scopeKey;
      matchedView = view;
      activeTab = cur;
      isOpen = true;
      break;
    }
    if (!isOpen && domAuxOpen && typeof document !== 'undefined') {
      const domBrowserTab = document.querySelector?.('[data-tab-id^="browser__"][aria-selected="true"],[data-testid*="browser-tab"][aria-selected="true"],[id^="browser__"][aria-selected="true"]');
      if (domBrowserTab) {
        isOpen = true;
        activeTab = {
          id: domBrowserTab.getAttribute('data-tab-id') || domBrowserTab.getAttribute('id') || 'browser__dom',
          title: (domBrowserTab.textContent || '').trim(),
          content: { type: 'browserView' }
        };
        matchedScope = cascadeId ? `cascadeId:${cascadeId}` : '';
      }
    }
    if (!isOpen || !activeTab) {
      return { isOpen: false, isBrowser: false, isMaximized: false, cascadeId, scopeKey: '', tabId: '', tabKey: '', url: '', title: '', conversationTitle: '', modifiedSec: 0, waitingStepsCount: 0, notFullyIdle: false, latestReply: '' };
    }
    const tabId = String(activeTab.id || '');
    const meta = activeTab.content?.browserView || activeTab.content?.webviewBrowserView || activeTab.content?.webBrowserView || activeTab.content?.browser || activeTab.content || {};
    let url = String(meta.url || meta.currentUrl || meta.initialUrl || meta.src || activeTab.url || '').trim();
    if (!url && typeof document !== 'undefined') {
      const addr = document.querySelector?.('[data-testid="browser-address-input"],[data-testid*="browser-url"] input,input[aria-label*="URL"],input[type="url"]');
      const rawAddr = String(addr?.value || addr?.textContent || '').trim();
      if (/^https?:\/\//i.test(rawAddr)) url = rawAddr;
    }
    const title = String(meta.title || activeTab.title || url || '').trim();
    const tabKey = String(meta.tabKey || (matchedScope && tabId ? `${matchedScope}::${tabId}` : '')).trim();
    let isMaximized = Boolean(
      matchedView?.isMaximized
      || matchedView?.maximized
      || s?.auxPane?.maximizedByScope?.[matchedScope]
      || s?.sidePanelV2?.maximizedByTreeKey?.[matchedScope]
      || (typeof document !== 'undefined' && document.querySelector?.('[data-side-panel-maximized="true"],[data-aux-pane-maximized="true"]'))
    );
    if (!isMaximized && typeof document !== 'undefined') {
      const convView = document.querySelector?.('[data-testid="conversation-view"]');
      const rect = convView?.getBoundingClientRect?.();
      if (!convView || (rect && (rect.width < 80 || rect.height < 80))) {
        isMaximized = true;
      }
    }
    const summary = cascadeId ? s?.trajectorySummaries?.summaries?.[cascadeId] : null;
    return {
      isOpen: true,
      isBrowser: true,
      isMaximized,
      cascadeId,
      scopeKey: matchedScope,
      tabId,
      tabKey,
      url,
      title,
      conversationTitle: String(summary?.annotations?.title || summary?.summary || '').trim(),
      modifiedSec: Number(summary?.lastModifiedTime?.seconds || 0),
      waitingStepsCount: Array.isArray(summary?.waitingSteps) ? summary.waitingSteps.length : 0,
      notFullyIdle: Boolean(summary?.notFullyIdle),
      latestReply: latestAgentReplySnippet(cascadeId)
    };
  }
  function formatStepContextItems(items) {
    if (!Array.isArray(items)) return '';
    return items.map(item => {
      const c = item?.chunk?.case;
      if (c === 'text') return String(item.chunk.value || '');
      if (c === 'contextScope' || c === 'contextScopeItem') {
        const sc = item.chunk.value?.scopeItem || item.chunk.value || {};
        const label = String(sc.label || sc.title || sc.relativePath || sc.absoluteUri || sc.uri || '').trim();
        return label ? `@${label}` : '';
      }
      return String(item?.chunk?.value?.text || '');
    }).join('').trim();
  }
  function stepToneFromStatus(status) {
    if (status === 9 || status === 'WAITING') return 'waiting';
    if (status === 7 || status === 'ERROR' || status === 6 || status === 'CANCELED' || status === 12 || status === 'INTERRUPTED') return status === 7 || status === 'ERROR' ? 'error' : 'stopped';
    if (isStepStatusInFlight(status)) return 'running';
    return 'done';
  }
  function parseToolArgsPreview(rawJson) {
    if (!rawJson || typeof rawJson !== 'string') return '';
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed && typeof parsed === 'object') {
        const val = parsed.toolSummary || parsed.Role || parsed.Description || parsed.CommandLine || parsed.Path || parsed.TargetFile || parsed.query || parsed.pattern || '';
        if (val) return String(val).replace(/^file:\/\/\/+/i, '').trim();
      }
    } catch {}
    return '';
  }
  function summarizeToolStep(item, idx) {
    const c = String(item?.step?.case || '').trim();
    const v = item?.step?.value || {};
    const metaTool = item?.metadata?.toolCall || {};
    const toolName = String(metaTool.name || c || 'tool').trim();
    const argsPreview = String(metaTool.argumentsJson || '').trim();
    const target = (String(
      v.commandLine || v.command || v.cmd
      || v.absolutePathUri || v.targetFile || v.filePath || v.path || v.directoryPath
      || v.query || v.pattern || v.url
      || v.description || ''
    ).replace(/^file:\/\/\/+/i, '').trim()) || parseToolArgsPreview(argsPreview);
    const output = String(
      v.combinedOutput?.full || v.combinedOutput?.stdout || v.stdout || v.output || v.result || v.error || v.message || ''
    ).trim();
    return {
      kind: 'tool',
      id: `tool-${idx}-${toolName}`,
      name: toolName,
      caseName: c,
      target: target.slice(0, 220),
      args: (argsPreview || target).slice(0, 1200),
      output: output.slice(0, 2400),
      status: stepToneFromStatus(item?.status)
    };
  }
  function normalizeConversationSteps(steps = []) {
    if (!Array.isArray(steps) || !steps.length) return [];
    const entries = [];
    for (let i = 0; i < steps.length; i++) {
      const item = steps[i];
      const c = String(item?.step?.case || '').trim();
      const v = item?.step?.value || {};
      if (!c || ['systemMessage', 'checkpoint', 'ephemeralMessage', 'taskBoundary'].includes(c)) continue;
      if (item?.metadata?.toolCall?.name === 'update_focus') continue;
      if (c === 'userInput') {
        const text = formatStepContextItems(v.items) || extractItemsPlainText(v.items);
        const media = Array.isArray(v.media) ? v.media.map((m, mi) => ({
          name: String(m?.description || `image-${mi + 1}`),
          mimeType: String(m?.mimeType || 'image/png'),
          uri: String(m?.uri || '')
        })) : [];
        if (text || media.length) {
          entries.push({ kind: 'user', id: `user-${i}`, text, media, status: stepToneFromStatus(item?.status) });
        }
        continue;
      }
      if (c === 'plannerResponse') {
        const thinking = String(v.thinking || '').trim();
        const markdown = String(v.modifiedResponse || v.response || '').trim();
        const toolCalls = Array.isArray(v.toolCalls) ? v.toolCalls : [];
        const tone = stepToneFromStatus(item?.status);
        if (thinking) {
          entries.push({ kind: 'thinking', id: `think-${i}`, text: thinking, status: tone });
        }
        if (markdown) {
          entries.push({
            kind: 'assistant',
            id: `asst-${i}`,
            text: markdown,
            isUpdate: toolCalls.length > 0,
            status: tone
          });
        }
        if (toolCalls.length && tone === 'running') {
          const nextCase = String(steps[i + 1]?.step?.case || '');
          if (!nextCase || nextCase === 'plannerResponse') {
            for (let ti = 0; ti < toolCalls.length; ti++) {
              const tc = toolCalls[ti];
              entries.push({
                kind: 'tool',
                id: `pending-tc-${i}-${ti}`,
                name: String(tc?.name || 'tool'),
                caseName: String(tc?.name || ''),
                target: '',
                args: String(tc?.argumentsJson || '').slice(0, 1200),
                output: '',
                status: 'running'
              });
            }
          }
        }
        continue;
      }
      if (c === 'notifyUser') {
        const markdown = String(v.message || '').trim();
        if (markdown) {
          entries.push({ kind: 'assistant', id: `notify-${i}`, text: markdown, isUpdate: false, status: stepToneFromStatus(item?.status) });
        }
        continue;
      }
      if (c === 'errorMessage') {
        const err = v.error || v;
        const msg = String(err?.userErrorMessage || err?.shortError || err?.message || '').trim();
        if (msg) entries.push({ kind: 'error', id: `err-${i}`, text: msg, status: 'error' });
        continue;
      }
      entries.push(summarizeToolStep(item, i));
    }
    return entries;
  }
  function findAgentStateForCascade(cascadeId = '') {
    if (!cascadeId || typeof document === 'undefined') return null;
    try {
      const els = [
        ...(document.querySelectorAll?.('[aria-label="Message input"],[data-agy-original-aria-label="Message input"],[data-testid="conversation-view"]') || []),
        pageSource()
      ].filter(Boolean);
      for (const el of els) {
        const asp = providers(el).find(p => p.value?.cascadeContext)?.value?.cascadeContext?.state?.agentStateProvider;
        const st = asp?.getState?.();
        if (st?.conversationId === cascadeId) return { asp, state: st };
      }
    } catch {}
    return null;
  }
  function conversationSnapshotSync(cascadeId = '') {
    if (!cascadeId) return { conversationId: '', entries: [], status: 0, isRunning: false, stepCount: 0, source: 'empty' };
    const hit = findAgentStateForCascade(cascadeId);
    const st = hit?.state || null;
    const rawSteps = Array.isArray(st?.trajectorySlice?.stepsInSlice) ? st.trajectorySlice.stepsInSlice : [];
    const exec = executionState(cascadeId);
    const summary = store()?.getState?.()?.trajectorySummaries?.summaries?.[cascadeId];
    const status = Number(st?.status ?? exec?.status ?? summary?.status ?? 0);
    const isRunning = isRunningCascadeStatus(status) || Boolean(exec?.live?.inFlightStep || summary?.notFullyIdle);
    return {
      conversationId: cascadeId,
      entries: normalizeConversationSteps(rawSteps),
      status,
      isRunning,
      stepCount: rawSteps.length,
      source: rawSteps.length ? 'agentState' : 'empty'
    };
  }
  async function fetchConversationSnapshot(cascadeId = '') {
    if (!cascadeId) return { conversationId: '', entries: [], status: 0, isRunning: false, stepCount: 0, source: 'empty' };
    const syncSnap = conversationSnapshotSync(cascadeId);
    try {
      const svc = sendService || service();
      if (typeof svc?.getCascadeTrajectory === 'function') {
        const data = await svc.getCascadeTrajectory({ cascadeId });
        const fullSteps = Array.isArray(data?.trajectory?.steps) ? data.trajectory.steps : null;
        if (fullSteps && (!syncSnap.entries.length || fullSteps.length >= syncSnap.stepCount)) {
          const summary = store()?.getState?.()?.trajectorySummaries?.summaries?.[cascadeId];
          const exec = executionState(cascadeId);
          const status = Number(data?.status ?? exec?.status ?? summary?.status ?? syncSnap.status ?? 0);
          return {
            conversationId: cascadeId,
            entries: normalizeConversationSteps(fullSteps),
            status,
            isRunning: isRunningCascadeStatus(status) || Boolean(exec?.live?.inFlightStep || summary?.notFullyIdle),
            stepCount: fullSteps.length,
            source: 'trajectory'
          };
        }
      }
    } catch {}
    return syncSnap;
  }
  function recentWorkspaces() {
    const s=store()?.getState?.();
    const summaries=s?.trajectorySummaries?.summaries;
    if(!summaries||typeof summaries!=='object')return [];
    const byUri=new Map();
    for(const summary of Object.values(summaries)){
      if(!summary)continue;
      const uri=extractWorkspaceUriFromSummary(summary);
      if(!uri)continue;
      const meta=summary.trajectoryMetadata||{};
      const modifiedSec=Number(summary.lastModifiedTime?.seconds||meta.createdAt?.seconds||summary.createdTime?.seconds||0);
      const updatedAtMs=modifiedSec>0?modifiedSec*1000:0;
      const key=uri.replace(/^file:\/\/\/[A-Z]:/i,drive=>drive.toLowerCase());
      const prev=byUri.get(key);
      if(!prev||updatedAtMs>prev.updatedAtMs){
        byUri.set(key,{uri,name:workspaceNameFromUri(uri)||uri,updatedAtMs});
      }
    }
    return [...byUri.values()].sort((a,b)=>(b.updatedAtMs-a.updatedAtMs)||a.name.localeCompare(b.name)).slice(0,20);
  }
  function sidebarProjects() {
    const list=store()?.getState?.()?.sidebarProjects?.projects;
    return Array.isArray(list)?list:[];
  }
  function isSidecarInternalProject(id,name,folderUri,projObj=null,sidecarIds=null) {
    if(projObj?.sidecar)return true;
    const uri=String(folderUri||'').toLowerCase();
    if(uri.includes('/sidecar_data/')||uri.includes('\\sidecar_data\\'))return true;
    const cleanName=String(name||'').trim();
    if(sidecarIds&&sidecarIds.has(id))return true;
    if(cleanName&&/^[a-z0-9_.-]+\/(?:inspector|swarm_board)$/i.test(cleanName))return true;
    return false;
  }
  function movableProjects(includeProjectId='') {
    const sidecarIds=new Set();
    try{
      const ext=featureRegistry()?.get?.('extensibility');
      const rawSidecars=ext?.provider?.getState?.()?.sidecars||ext?.getSidecars?.()||[];
      for(const sc of Array.isArray(rawSidecars)?rawSidecars:[]){
        const pid=sc?.userConfig?.projectId||sc?.projectId;
        if(typeof pid==='string'&&pid)sidecarIds.add(pid);
      }
    }catch{}
    const byId=new Map();
    for(const item of sidebarProjects()){
      const id=String(item?.id||'').trim();
      if(!id||id==='outside-of-project'||id==='standalone')continue;
      const folderUri=Array.isArray(item?.folderUris)?item.folderUris[0]||'':(item?.folderUri||'');
      const name=String(item?.name||item?.label||workspaceNameFromUri(folderUri)||id).trim();
      if(id!==includeProjectId&&isSidecarInternalProject(id,name,folderUri,item,sidecarIds))continue;
      const kind=String(folderUri).includes('/ssh-projects/')?'ssh':'folder';
      byId.set(id,{id,name,archived:false,folderUri,kind});
    }
    const pms=providers(pageSource()).find(p=>p.value?.core?.projectManagementService)?.value?.core?.projectManagementService;
    const pStates=pms?.projectsStateProvider?.getState?.();
    if(Array.isArray(pStates)){
      for(const entry of pStates){
        const proj=entry?.project||entry;
        const id=String(proj?.id||'').trim();
        if(!id||id==='outside-of-project'||id==='standalone'||entry?.isPlaceholder||proj?.coordinator)continue;
        const prev=byId.get(id);
        const name=String(proj?.name||prev?.name||id).trim();
        const folderUri=prev?.folderUri||'';
        if(id!==includeProjectId&&isSidecarInternalProject(id,name,folderUri,proj,sidecarIds)){
          byId.delete(id);
          continue;
        }
        const archived=Boolean(proj?.archived);
        if(archived&&id!==includeProjectId){
          byId.delete(id);
          continue;
        }
        const kind=proj?.backendType===2||proj?.backendType===3?'cloud':(prev?.kind||'folder');
        byId.set(id,{id,name,archived,folderUri,kind});
      }
    }
    return [...byId.values()];
  }
  function conversationProjectId(cascadeId='') {
    if(!cascadeId)return 'outside-of-project';
    const summary=store()?.getState?.()?.trajectorySummaries?.summaries?.[cascadeId];
    return normalizeProjectTarget(summary?.trajectoryMetadata?.projectId||summary?.projectId||'');
  }
  function isMovableConversation(cascadeId='') {
    if(!validCascadeId(cascadeId))return false;
    const summary=store()?.getState?.()?.trajectorySummaries?.summaries?.[cascadeId];
    if(!summary||summary.annotations?.archived||summary.annotations?.coordinator)return false;
    const meta=summary.trajectoryMetadata||{};
    if(meta.parentConversationId||summary.parentConversationId||Number(meta.nestingDepth||summary.nestingDepth||0)>0||meta.isBattleModeFork)return false;
    if(summary.trajectoryType===22&&!btwDetachedSet.has(cascadeId))return false;
    if(btwSubtreeEnabled&&btwTreeSnapshot().parentByChild[cascadeId])return false;
    return true;
  }
  function applySingleProjectMove(cascadeId,targetProjectId,{silentRefresh=false}={}) {
    if(syncingProjectMoves||!validCascadeId(cascadeId))return false;
    const st=store();
    const summary=st?.getState?.()?.trajectorySummaries?.summaries?.[cascadeId];
    if(!st?.dispatch||!summary)return false;
    const normalized=normalizeProjectTarget(targetProjectId);
    const cur=normalizeProjectTarget(summary.trajectoryMetadata?.projectId||summary.projectId||'');
    const prevReq=activeProjectMoveRequests.get(cascadeId);
    if(cur===normalized&&prevReq?.projectId===normalized)return false;
    const requestId=`agy-proj-move-${cascadeId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,6)}`;
    // Record BEFORE st.dispatch because Redux notifies subscribers synchronously inside dispatch()!
    activeProjectMoveRequests.set(cascadeId,{requestId,projectId:normalized});
    syncingProjectMoves=true;
    try{
      if(prevReq?.requestId){
        try{st.dispatch({type:'trajectorySummaries/dropOptimisticAnnotationBatch',payload:{cascadeIds:[cascadeId],requestId:prevReq.requestId}});}catch{}
      }
      st.dispatch({type:'trajectorySummaries/applyOptimisticAnnotationBatch',payload:{cascadeIds:[cascadeId],annotations:{projectId:normalized},requestId}});
      st.dispatch({type:'trajectorySummaries/settleOptimisticAnnotationBatch',payload:{cascadeIds:[cascadeId],requestId}});
    }catch{
      if(prevReq)activeProjectMoveRequests.set(cascadeId,prevReq);
      else activeProjectMoveRequests.delete(cascadeId);
      return false;
    }finally{
      syncingProjectMoves=false;
    }
    const childIds=btwSubtreeEnabled?btwTreeSnapshot().childrenByParent[cascadeId]:null;
    if(Array.isArray(childIds)&&childIds.length){
      for(const sqId of childIds)syncedBtwSummarySig.delete(sqId);
      hydrateBtwSummaries();
    }
    if(!silentRefresh)refreshSidebarList();
    return true;
  }
  function applyProjectOverrides(overrides) {
    if(!overrides||typeof overrides!=='object')return 0;
    let changed=0;
    for(const [cid,pid] of Object.entries(overrides)){
      if(applySingleProjectMove(cid,pid,{silentRefresh:true}))changed++;
    }
    if(changed>0)refreshSidebarList();
    return changed;
  }
  async function detachBtwConversation(sqId,parentId='') {
    if(!validCascadeId(sqId))throw new Error('无效的侧边对话 ID');
    const st=store();
    const summaries=st?.getState?.()?.trajectorySummaries?.summaries||{};
    const snap=btwTreeSnapshot();
    const ownerId=parentId||snap.parentByChild[sqId]||'';
    const title=String(summaries[sqId]?.annotations?.title||snap.titlesByChild[sqId]||summaries[sqId]?.summary||'').trim();
    const svc=service();
    const forked=await svc.forkConversation({sourceCascadeId:sqId,forkAtStepIndex:-1,targetForkWorkspace:1});
    const newConversationId=forked?.newCascadeId;
    if(!validCascadeId(newConversationId)||newConversationId===sqId)throw new Error('未能创建独立会话');
    try{
      if(title&&typeof svc.updateConversationAnnotations==='function'){
        const ann=typeof YF==='object'&&YF?.ConversationAnnotationsSchema&&typeof Wb==='function'
          ?Wb(YF.ConversationAnnotationsSchema,{title})
          :{title};
        await svc.updateConversationAnnotations([newConversationId],ann,true);
      }
    }catch{}
    try{await svc.deleteCascadeTrajectory?.(sqId);}catch{}
    if(ownerId&&st?.dispatch){
      const rmReq=`agy-detach-sq-${Date.now().toString(36)}`;
      st.dispatch({type:'trajectorySummaries/applyOptimisticAnnotationBatch',payload:{cascadeIds:[ownerId],annotations:{removeSideQuestionCascadeId:sqId},requestId:rmReq}});
      st.dispatch({type:'trajectorySummaries/settleOptimisticAnnotationBatch',payload:{cascadeIds:[ownerId],requestId:rmReq}});
      try{
        const svc=service();
        const curIds=summaries[ownerId]?.annotations?.sideQuestionCascadeIds;
        if(Array.isArray(curIds)&&typeof svc?.updateConversationAnnotations==='function'){
          const remaining=curIds.filter(x=>x!==sqId);
          const ann=typeof YF==='object'&&YF?.ConversationAnnotationsSchema&&typeof Wb==='function'
            ?Wb(YF.ConversationAnnotationsSchema,{sideQuestionCascadeIds:remaining})
            :{sideQuestionCascadeIds:remaining};
          await svc.updateConversationAnnotations([ownerId],ann,true).catch(()=>{});
        }
      }catch{}
    }
    btwDetachedSet.add(sqId);
    refreshSidebarList();
    return {ok:true,newConversationId};
  }
  function projectIdFromElement(element) {
    for(let node=fiber(element);node;node=node.return){
      if(typeof node.memoizedProps?.projectId==='string'&&node.memoizedProps.projectId)return node.memoizedProps.projectId;
    }
    return '';
  }
  async function createNativeProject({id,name,folderUri}={}) {
    const core=providers(pageSource()).find(p=>p.value?.core?.projectManagementService)?.value?.core;
    const pms=core?.projectManagementService;
    if(!pms||typeof pms.createProject!=='function')throw new Error('当前 Antigravity 客户端暂不支持原生项目创建接口');
    const nb=globalThis.__agyNativeBindings||{};
    const resSchema=nb.projectResourceSchema;
    const projSchema=nb.projectSchema;
    const factory=nb.createProjectFactory;
    const resProto=typeof Wb==='function'&&resSchema
      ?Wb(resSchema,{type:{case:'folderUri',value:folderUri}})
      :{type:{case:'folderUri',value:folderUri}};
    const projProto=typeof factory==='function'
      ?factory(name,id,[resProto],false)
      :(typeof Wb==='function'&&projSchema
        ?Wb(projSchema,{id,name,projectResources:{resources:[resProto]},isWorkspaceOnly:false})
        :{id,name,projectResources:{resources:[resProto]},isWorkspaceOnly:false});
    await pms.createProject(projProto);
    try{core.storageService?.store?.('lastCreatedProjectId',id);}catch{}
    try{
      const r=router();
      if(typeof r?.navigate==='function')await r.navigate({to:'/',search:{project:id}});
    }catch{}
    return {ok:true,projectId:id};
  }
  function activateConversationPane(cascadeId='') {
    if(!validCascadeId(cascadeId))return false;
    const st=store();
    if(!st?.dispatch)return false;
    try{
      const mcl=st.getState?.()?.multiConvoLayout;
      const root=mcl?.rootNode;
      let ids=[cascadeId];
      if(root&&root.type==='split'&&Array.isArray(root.children)){
        const leaves=[],walk=n=>{if(!n)return;if(n.type==='pane')leaves.push(n);else if(Array.isArray(n.children))n.children.forEach(walk);};
        walk(root);
        const focusId=mcl.focusedPaneId||leaves[0]?.id;
        if(leaves.length>1){
          const existing=leaves.find(p=>p.cascadeId===cascadeId);
          ids=existing?leaves.map(p=>p.cascadeId):leaves.map(p=>p.id===focusId?cascadeId:p.cascadeId);
        }
      }
      st.dispatch({type:'multiConvoLayout/setLayoutFromUrl',payload:{ids,focusedId:cascadeId,savedLayout:null}});
      st.dispatch({type:'conversation/setCascadeId',payload:{cascadeId}});
      return true;
    }catch{return false;}
  }
  // Wrap the shared native handler so paste, drop, and attach keep native permissions and limits.
  const mediaHandlerName=hookNames.composerMediaHandler;
  const originalMediaHandler=mediaHandlerName&&globalThis[mediaHandlerName];
  const mediaHandlers=new WeakMap();
  let imageCompactEnabled=false;
  let docCompactEnabled=false;
  const wrappedMediaHandler=function(...args){
    const native=originalMediaHandler.apply(this,args);
    if(typeof native?.handleMediaFiles!=='function'||typeof native.handleMediaPaste!=='function')return native;
    let handlers=mediaHandlers.get(native);
    if(handlers)return handlers;
    const slots=()=>Math.max(0,(args[4]??5)-args[1]);
    const compactor=()=>runtimeEnabled&&imageCompactEnabled&&!disposed&&globalThis.__agyInlineImages?.compactAttachment;
    const docCompactor=()=>runtimeEnabled&&docCompactEnabled&&!disposed&&globalThis.__agyLongPaste?.compactDocumentFile;
    const isDocEligible=file=>Boolean(docCompactor()&&globalThis.__agyLongPaste?.isCompactableDocument?.(file));
    const eligible=file=>['image/png','image/jpeg','image/webp'].includes(file?.type)
      && (args[5]==null || (args[5].get?.(file.type)===true&&args[5].get?.('image/webp')===true));
    handlers={...native,
      handleMediaFiles(files){
        const compact=compactor();
        const compactDoc=docCompactor();
        if((!compact&&!compactDoc)||!files?.length)return native.handleMediaFiles(files);
        const all=Array.from(files);
        const hasDocs=Boolean(compactDoc&&all.some(isDocEligible));
        const availSlots=slots();
        const hasImages=Boolean(compact&&availSlots&&all.slice(0,availSlots).some(eligible));
        if(!hasDocs&&!hasImages)return native.handleMediaFiles(files);
        if(!hasDocs){
          return Promise.all(all.slice(0,availSlots).map(file=>eligible(file)?compact(file,undefined,args[5]):file))
            .then(first=>native.handleMediaFiles(compactor()?[...first,...all.slice(first.length)]:all),()=>native.handleMediaFiles(all));
        }
        return (async()=>{
          const passthrough=[];
          for(const file of all){
            if(isDocEligible(file)){
              try{
                const res=await compactDoc(file,{nativeAttach:raw=>native.handleMediaFiles([raw]),supportedMimeTypes:args[5]});
                if(res?.handled)continue;
              }catch{}
            }
            passthrough.push(file);
          }
          if(!passthrough.length)return;
          const imgCompact=compactor();
          const remSlots=slots();
          if(!imgCompact||!remSlots||!passthrough.slice(0,remSlots).some(eligible))return native.handleMediaFiles(passthrough);
          const first=await Promise.all(passthrough.slice(0,remSlots).map(file=>eligible(file)?imgCompact(file,undefined,args[5]):file)).catch(()=>passthrough.slice(0,remSlots));
          return native.handleMediaFiles(compactor()?[...first,...passthrough.slice(first.length)]:passthrough);
        })();
      },
      async handleMediaPaste(item){
        const compact=compactor();
        const compactDoc=docCompactor();
        if((!compact&&!compactDoc)||item?.webkitGetAsEntry?.()?.isDirectory)return native.handleMediaPaste(item);
        const file=item?.getAsFile?.();
        if(isDocEligible(file)){
          try{
            const res=await compactDoc(file,{nativeAttach:raw=>native.handleMediaFiles([raw]),supportedMimeTypes:args[5]});
            if(res?.handled)return;
          }catch{}
          return native.handleMediaPaste({getAsFile:()=>file});
        }
        if(!compact||!slots()||!eligible(file))return native.handleMediaPaste(item);
        // The clipboard item may no longer be readable after awaiting the conversion.
        let output=file;
        try{output=await compact(file,undefined,args[5]);}catch{}
        return output!==file&&compactor()?native.handleMediaFiles([output]):native.handleMediaPaste({getAsFile:()=>file});
      }
    };
    mediaHandlers.set(native,handlers);
    return handlers;
  };
  if(typeof originalMediaHandler==='function')globalThis[mediaHandlerName]=wrappedMediaHandler;
  globalThis.__agyNativeAdapter = { version,get active(){return !disposed;},get stageUpdates(){return runtimeEnabled&&stageUpdatesEnabled;},get pendingEdit(){return pendingEdit;},get keepAliveInFlight(){return keepAliveInFlightCid;},onEditChange,onGoalDetected,beginEdit,suspendEdit,resumeEdit,getSuspendedEdit,clearSuspendedEdits,editDraftSnapshots,cancelEdit,cancelInvocation,resumeGoalInvocation,sendChatMessage,ensureRequestHook,fiber, providers, service, authService, startAccountLogin,loginUrl,onLoginUrlChange,cancelAccountLogin, wrap, store, router, overview, canToggleAuxPane, toggleAuxPane, openMaxSidecarPane, browserPanelState, conversationSnapshotSync, fetchConversationSnapshot, capabilities, executionState, unreadCount, workspaceUri, recentWorkspaces, sidebarProjects, movableProjects, conversationProjectId, isMovableConversation, applySingleProjectMove, applyProjectOverrides, btwTreeSnapshot, hydrateBtwSummaries, setBtwSubtree, setBtwPersistenceHooks, setBtwTreeState, archiveBtwConversation, deleteBtwConversation, detachBtwConversation, activateConversationPane, projectIdFromElement, createNativeProject, setCustomSidePanel, conversationDirectory, unarchiveConversations, deleteConversations, subagents, openSubagent, composerCascadeId, fileTreeEntry, findComposer, isNestedComposer, getComposerText, setComposerText, attachFileToComposer, attachConversationToComposer, setEnabled, setContextLimit, setStageUpdates, setEfficientIO, setPragmaticCoding, setGoalBar, setPrefixLock, setCacheKeepAlive, getFrozenPlannerSnapshot, isConversationIdleForKeepAlive, sendKeepAlivePing, sendBackgroundCompact, setInlineImages, setInlineImagesLanguage, setConversationGoal, setSidebarProjectLimit, setSidebarProjectPin, setSidebarDrawers, setSidebarFoldState, sidebarDrawerSnapshot, useConversationProjectPin, installPage, fork, forkViaSideQuestion, forkPoint, nextBranchTitle, renameForkedConversation, userMessage, userMessageText,finalResponseText, navigateTurn, replaceText, editAndResend,
    updateConversationAnnotations,fileMentionScope,
    setImageCompact(enabled){imageCompactEnabled=enabled===true;},
    setDocCompact(enabled){docCompactEnabled=enabled===true;},
    dispose(){disposed=true;if(mediaHandlerName&&globalThis[mediaHandlerName]===wrappedMediaHandler)globalThis[mediaHandlerName]=originalMediaHandler;keepAliveInFlightCid='';keepAliveSendingCid='';frozenPlannerSnapshots.clear();lastRequestTemplates.clear();globalThis.__agyInlineImages?.dispose?.();if(typeof stopPinStorageWatch==='function')stopPinStorageWatch();else stopPinStorageWatch?.dispose?.();for(const [cid,entry] of activeProjectMoveRequests){try{store()?.dispatch?.({type:'trajectorySummaries/dropOptimisticAnnotationBatch',payload:{cascadeIds:[cid],requestId:entry.requestId}});}catch{}}activeProjectMoveRequests.clear();syncedBtwSummarySig.clear();btwArchivedSet.clear();btwDeletedSet.clear();btwPersistenceHooks=null;btwDiskMeta={};sidebarCollapsedProjects.clear();sidebarExpandedProjects.clear();sidebarProjectCounts.clear();sidebarLoosePinnedCount=0;sidebarForceExpandAll=false;sidebarDrawersEnabled=false;clearCustomSidePanels();suspendedEdits.clear();conversationGoals.clear();goalDetectListeners.clear();cancelEdit({restoreDraft:false});editListeners.clear();if(sendService&&originalSend)sendService.sendUserCascadeMessage=originalSend;if(originalResolve)globalThis[hookNames.resolve]=originalResolve;if(originalScopePill&&hookNames.contextScopePill&&globalThis[hookNames.contextScopePill]===wrappedScopePill)globalThis[hookNames.contextScopePill]=originalScopePill;if(originalSegmentRender&&globalThis[hookNames.segment]===stageSegmentRender)globalThis[hookNames.segment]=originalSegmentRender;let sidebarRestored=false;if(originalSidebarItems&&hookNames.sidebarItems&&globalThis[hookNames.sidebarItems]===wrappedSidebarItems){globalThis[hookNames.sidebarItems]=originalSidebarItems;sidebarRestored=true;}if(originalSidebarData&&hookNames.sidebarData&&globalThis[hookNames.sidebarData]===wrappedSidebarData){globalThis[hookNames.sidebarData]=originalSidebarData;sidebarRestored=true;}if(originalProjectHeader&&hookNames.projectHeader&&globalThis[hookNames.projectHeader]===wrappedProjectHeader){globalThis[hookNames.projectHeader]=originalProjectHeader;sidebarRestored=true;}if(sidebarRestored)refreshSidebarList();} };
})();
