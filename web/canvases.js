// Canvas controls never receive executable expressions, SQL or arbitrary URLs.
function element(parent, tag, label, cls) {
  const el = document.createElement(tag);
  if (label != null) el.textContent = label;
  if (cls) el.className = cls;
  parent.append(el);
  return el;
}
function button(parent, title, fn, cls = 'ghost') {
  const b = element(parent, 'button', title, cls);
  b.type = 'button'; b.onclick = fn; return b;
}
function select(parent, label, items, selected, onChange) {
  const el = element(parent, 'select'); el.setAttribute('aria-label', label);
  setOptions(el, items, selected);
  el.onchange = () => onChange(el.value); return el;
}
function setOptions(el, items, selected) {
  el.replaceChildren(...items.map(([key, title]) => new Option(title, key)));
  el.value = String(selected);
}
function versionOptions(versions) {
  return versions.slice().reverse().map(v=>[v.revision,'版本 '+v.revision+' · '+new Date(v.at).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})]);
}

export function initCanvases({ state, api, draft, render, openRef, flush }) {
  const entry = document.getElementById('btnCanvases');
  const modal = element(document.body, 'dialog', null, 'canvas-dialog');
  modal.setAttribute('aria-label', '会话画布');
  let serial = 0, session = '', owner, pending, enabled = false, beforeLeave;
  const path = () => `/v1/sessions/${encodeURIComponent(session)}/canvases`;
  const current = n => n === serial && session === state.sessionId && owner === state.account?.username && modal.open;
  // Session teardown must discard the old editor without sending its inputs under another identity.
  const close = () => { ++serial; beforeLeave=undefined; modal.close(); content.replaceChildren(); modal.replaceChildren(); };
  function leave(n, next) {
    if (n !== serial || !modal.open) return;
    if (!current(n)) return close();
    return beforeLeave ? beforeLeave(next) : next();
  }
  modal.addEventListener('cancel', e => { e.preventDefault(); return leave(serial,close); });
  const head = element(modal, 'header');
  const title = element(head, 'h2', '会话画布');
  const content = element(modal, 'div', null, 'canvas-content');
  const message = element(modal, 'p', '', 'canvas-note'); message.setAttribute('role', 'status');
  function start(caption) {
    session = state.sessionId;
    owner = state.account?.username;
    beforeLeave = undefined;
    if (!session) throw Error('请先打开一个会话');
    const n = ++serial;
    head.replaceChildren(title);title.textContent = caption;
    button(head, '关闭', () => leave(n,close));content.replaceChildren();message.textContent = '载入中…';
    modal.replaceChildren(head, message, content);
    if (!modal.open) modal.showModal();
    return n;
  }
  function fail(n, err) {
    if (!current(n)) return;
    message.textContent = err?.code === 'REVISION_CONFLICT' ? '画布已有更新，请重新打开再编辑。' : '操作失败：' + (err?.message || '请刷新后重试');
    button(message, '重新打开', () => leave(n,()=>list()));
  }
  async function list(taskId) {
    if (!state.sessionId) return;
    const n = start(taskId ? '保存交互视图' : '会话画布');
    try {
      const { items } = await api(path()); if (!current(n)) return;
      message.textContent = taskId ? '保存为新画布，或将已复核的结果应用到已有画布。' : '每份画布保留最近 30 个版本，原回答不变。';
      if (taskId) {
        const form = element(content, 'form', null, 'canvas-tools');
        const name = element(form, 'input'); name.maxLength = 64; name.required = true; name.placeholder = '画布名称'; name.setAttribute('aria-label','画布名称');
        name.value = ('分析画布 ' + (items.length + 1));
        const save = button(form, '保存新画布', null, 'primary'); save.type = 'submit';
        form.onsubmit = async e => {
          e.preventDefault(); if (!current(n) || save.disabled) return;
          save.disabled = true;
          try { const b = await api(path(), { method:'POST', body:{ task_id:taskId, title:name.value.trim() } }); if (current(n)) open(b.id); }
          catch (err) { save.disabled = false; fail(n,err); }
        };
      }
      if (!items.length && !taskId) element(content,'p','还没有画布。生成交互视图后，点击「保存到画布」。');
      for (const item of items) {
        const row = element(content,'div',null,'canvas-row');
        button(row,(item.favorite ? '★ ' : '') + item.title,()=>open(item.id));
        element(row,'span','版本 ' + item.revision);
        if (taskId) button(row,'更新至此画布',async () => {
          if (!current(n) || !await (window.d4Desktop ?? window).confirm('用本次视图更新「' + item.title + '」？可从历史版本恢复。')) return;
          try { await api(path()+'/'+item.id,{method:'POST',body:{action:'replace',revision:item.revision,task_id:taskId}}); if(current(n)) open(item.id); }
          catch(err) { fail(n,err); }
        });
      }
    } catch (err) { fail(n,err); }
  }
  async function open(id, version) {
    const n = start('分析画布'); const url = path()+'/'+id;
    try {
      const board = await api(url+(version?'?version='+version:'')); if(!current(n)) return;
      const old = board.version !== board.revision;
      const { snapshot } = board;
      const model = snapshot.messages[0].createSurface.dataModel;
      if (!model.live) {
        message.textContent = "此历史画布已停用，原回答和数据仍可查看。";
        button(content, "全部画布", () => list());
        return;
      }
      title.textContent = board.title;
      message.textContent = old ? '历史版本只读。恢复将生成一个新版本。'
        : '修改会自动保存到当前画布，原回答保持不变。';
      let writing = false;
      async function mutate(body) {
        if(!current(n) || writing || old && body.action !== 'restore') return;
        writing = true;
        try {
          const result = await api(url,{method:'POST',body:{...body,revision:board.revision}});
          if(current(n)) result.deleted ? list() : open(id);
        } catch(e) { writing = false; fail(n,e); }
      }
      const tools = element(content,'div',null,'canvas-tools');
      button(tools,'全部画布',()=>leave(n,()=>list()));
      const history = select(tools,'历史版本',versionOptions(board.versions),board.version,v=>leave(n,()=>open(id, Number(v))));
      if(old) button(tools,'恢复此版',()=>mutate({action:'restore',version:board.version}),'primary');
      else {
        button(tools,board.favorite?'★ 已收藏':'☆ 收藏',()=>leave(n,()=>mutate({action:'favorite',favorite:!board.favorite})));
        button(tools,'重命名',async ()=>{const name=await (window.d4Desktop ?? window).prompt('画布名称',board.title);if(name?.trim())return leave(n,()=>mutate({action:'rename',title:name.trim()}));});
        button(tools,'继续分析',()=>leave(n,()=>{
          const note = Object.entries(board.snapshot.view?.inputs ?? model.live.states)
            .map(([key,value]) => (model.live.controls?.[key]?.label || key) + ' ' + value).join(' · ');
          const label = [board.title,'版本 '+board.revision,note].filter(Boolean).join(' · ');
          const focus=draft('沿用画布的选区和已存结果，继续分析', { task:board.source_task, label, revision:board.revision, id });
          if(typeof focus!=='function'){message.textContent=focus;return;}
          pending={session,owner,id,revision:board.revision,title:board.title};close();focus();
        }),'primary');
        button(tools,'删除',async ()=>{if(await (window.d4Desktop ?? window).confirm('删除画布及其所有版本？原回答和原数据保留。'))mutate({action:'delete'});});
      }
      const display = element(content,'d4-analysis');
      if (!old) {
        // Await the worker, debounce and any in-flight receipt before using board.snapshot or
        // removing the editor. Receipt handling may itself remount a newer board.
        let leaving = false;
        beforeLeave = async next => {
          const live = display.surfaceState?.live;
          if (!live && !flush) return next();
          if (leaving) {
            message.textContent = '画布仍在保存，直接关闭可能丢失本次修改。';
            button(message,'直接关闭',close);
            return;
          }
          leaving = true;
          history.value = String(board.version);
          let saved = false;
          try { saved = live ? await live.flush() : await flush(display); }
          catch { /* Keep the editor available for retry. */ }
          finally { leaving = false; }
          if (!current(n)) {
            if (n === serial) close();
            return;
          }
          if (!saved) {
            message.textContent = '画布修改尚未保存。';
            button(message,'重试',()=>leave(n,next));
            button(message,'放弃修改并关闭',close);
            return;
          }
          message.textContent = '修改会自动保存到当前画布，原回答保持不变。';
          return next();
        };
      }
      const interact=old?undefined:async input=>{
        if (!current(n) || writing) throw Error('请等待画布完成保存');
        writing=true;
        const controls = tools.querySelectorAll('button,select');
        for (const control of controls) control.disabled = true;
        try {
          const receipt=await api(url,{method:'POST',body:{action:'interact',revision:input.revision,input}});
          return receipt;
        } finally {
          writing=false;
          for (const control of controls) control.disabled = false;
        }
      };
      const actions = {
        readOnly:old, openRef, interact, fetch:async()=>board.snapshot,
        apply:async receipt=>{
          if (!current(n)) return;
          const delta = receipt?.snapshot;
          // Keep the mounted chart, local undo stack, scroll position and keyboard focus.
          // A stale or unsupported receipt requires a fresh, authorized board.
          if (receipt?.id !== id || delta?.mode !== 'state' || delta.base_revision !== board.revision
            || delta.revision !== board.revision + 1 || delta.revision !== receipt.revision
            || receipt.versions?.at(-1)?.revision !== delta.revision) return open(id);
          board.version = board.revision = delta.revision;
          board.versions = receipt.versions;
          board.snapshot = { ...board.snapshot, revision:delta.revision, view:delta.view };
          setOptions(history, versionOptions(board.versions), board.version);
          await render(display,id,delta,actions);
        },
      };
      await render(display,id,snapshot,actions);
    }catch(e){fail(n,e);}
  }
  entry.onclick=()=>list();
  return {
    enable(){enabled=true;entry.hidden=false;},
    get enabled(){return enabled;},
    reset(){pending=undefined;if(modal.open)close();},
    track(taskId){if(pending && pending.session===state.sessionId && pending.owner===state.account?.username && !pending.taskId)pending.taskId=taskId;},
    attach(holder,task,flushView){
      if(!enabled||task.status!=='succeeded'||!holder.isConnected||holder.querySelector('.canvas-save'))return;
      const bar=holder.querySelector('.scope.bar');if(!bar)return;
      const target=pending?.taskId===task.id&&pending.session===state.sessionId&&pending.owner===state.account?.username?pending:null;
      const afterSave = run => async event => {
        const trigger = event.currentTarget, active = state.sessionId, account = state.account?.username;
        if (trigger.disabled) return;
        trigger.disabled = true;
        try {
          if (flushView && !await flushView(holder)) return;
          if (holder.isConnected && active === state.sessionId && account === state.account?.username) await run();
        } finally { trigger.disabled = false; }
      };
      button(bar,'保存到画布',afterSave(()=>list(task.id)),'canvas-save');
      if(target)button(bar,'更新「'+target.title+'」',afterSave(async()=>{
        try{await api(path()+'/'+target.id,{method:'POST',body:{action:'replace',revision:target.revision,task_id:task.id}});if(holder.isConnected)open(target.id);}
        catch{if(holder.isConnected)list(task.id);}
      }));
    },
  };
}
