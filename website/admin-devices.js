'use strict';
const deviceConsole = (() => {
    const $ = id => document.getElementById(id);
    const api = '/api/feedback/admin/manage/';
    const statuses = {pending:'待领取',claimed:'已领取',revoked:'已撤销'};
    const platform = id => id.startsWith('TC-M-') ? 'macOS' : 'Windows';
    const stamp = value => value ? new Date(value).toLocaleString('zh-CN',{hour12:false}) : '暂无记录';
    const node = (tag,text,cls='') => {
        const el = document.createElement(tag);
        el.className = cls;
        el.textContent = text;
        return el;
    };
    function action(text,fn,cls) {
        const button = node('button',text,cls);
        button.onclick = fn;
        return button;
    }
    let offset=0,revision=0,selected=null,timer,busy=false;
    function notify(message) {
        clearTimeout(timer);
        $('notice').textContent=message;
        $('notice').hidden=false;
        timer=setTimeout(()=>$('notice').hidden=true,5000);
    }
    let generation=0;
    async function request(path, body) {
        const current=generation;
        const headers={'X-TCube-Admin':'1'};
        if(body) headers['Content-Type']='application/json';
        const response=await fetch(api+path,{
            method:body?'POST':'GET',headers,body:JSON.stringify(body),redirect:'error',
            signal:AbortSignal.timeout(15000),cache:'no-store'
        });
        const data=await response.json();
        if (current!==generation) throw Error('会话已变更');
        if (response.status===401) {
            document.dispatchEvent(new Event('admin-expired'));
            throw Error('登录已过期');
        }
        if(!response.ok || !data.ok) {
            const errors={invalid_device_id:'设备码格式或校验位错误',already_claimed:'设备已领取，无法撤销',
                admin_not_configured:'服务器尚未配置管理员令牌',idempotency_conflict:'请求编号冲突，请先核对记录'};
            throw Error(errors[data.error] || data.message || '请求失败');
        }
        return data;
    }
    function renderRecords() {
        const records=$('records');
        records.replaceChildren();
        for(const g of selected.grants) {
            if($('filter').value && g.status!==$('filter').value) continue;
            const item=node('div','','record'), row=node('div','','row');
            row.append(node('strong',g.type==='draw_tickets'?'抽卡次数 +'+g.amount:
                '重置图鉴 · '+(g.clearTickets?'清零次数':'保留次数')),node('em',statuses[g.status],g.status));
            if(g.status==='pending') row.append(action('撤销',()=>openOperation('revoke',g)));
            item.append(row,node('small',stamp(g.createdAt)+' · '+g.grantId));
            if(g.reason) item.append(node('p',g.reason));
            if(g.claimedAt || g.revokedAt) item.append(node('small',statuses[g.status]+' · '+stamp(g.claimedAt || g.revokedAt)));
            records.append(item);
        }
        if(!records.childElementCount) records.append(node('p','暂无符合条件的记录','empty'));
    }
    $('filter').onchange=renderRecords;
    function renderDetail(data) {
        selected=data;
        const {deviceId:id,device,summary,grants}=data;
        const detail=$('detail'), title=node('h2',''), stats=node('div','','stats'), buttons=node('div','','actions');
        title.append(node('code',id));
        detail.replaceChildren(node('small',platform(id)+'  /  '+(device?.appVersion || '暂无版本信息')),title,
            node('p',device?'最近同步请求 · '+stamp(device.lastClaimAt):'设备尚未登记，可提前下发。请核对标识码。'));
        if(device) detail.append(node('small','首次记录 · '+stamp(device.firstSeenAt)+'　 最近记录 · '+stamp(device.lastSeenAt)));
        for(const [name,value] of [['待领取记录',grants.filter(g=>g.status==='pending').length],['待领次数',summary.pendingTickets],['累计领取次数',summary.claimedTickets]]) {
            const cell=node('div','');
            cell.append(node('small',name),node('b',value));
            stats.append(cell);
        }
        buttons.append(action('＋ 下发抽卡次数',()=>openOperation('draw_tickets'),'primary'),
            action('重置图鉴',()=>openOperation('reset_collection'),'danger'));
        detail.append(stats,node('small','次数仅统计服务端发放，设备剩余次数未知。管理员下发也会更新最近记录。'),buttons);
        $('history').hidden=false;
        $('filter').value='';
        renderRecords();
        for(const button of $('devices').querySelectorAll('button')) button.classList.toggle('selected',button.dataset.id===id);
    }
    async function choose(id) {
        const version=++revision;
        selected=null;
        $('history').hidden=true;
        $('detail').textContent='正在读取设备…';
        try {
            const data=await request('devices/'+encodeURIComponent(id));
            if(version===revision) renderDetail(data);
        } catch(e) {
            if(version===revision) $('detail').textContent=e.message;
            notify(e.message);
        }
    }
    const limit=20;
    async function load(preferred, keepTarget=false) {
        const version=++revision;
        const q=$('query').value.trim().toUpperCase(), pending=$('pending').checked;
        const params=new URLSearchParams({q,pending:pending?'1':'0',limit,offset});
        $('devices').replaceChildren();
        $('history').hidden=true;
        $('detail').textContent='正在读取设备…';
        try {
            const {devices,total}=await request('devices?'+params);
            if(version!==revision) return;

            if(!devices.length && offset) { offset=0; return load(preferred); }
            $('total').textContent='共 '+total+' 台';
            $('page').textContent=(1+offset/limit)+' / '+Math.max(1,Math.ceil(total/limit));
            $('prev').disabled=!offset;
            $('next').disabled=offset+limit>=total;
            for(const d of devices) {
                const button=action('',()=>choose(d.deviceId));
                button.dataset.id=d.deviceId;
                button.append(node('code',d.deviceId),node('small',platform(d.deviceId)+' · '+(d.appVersion || '版本未知')+
                    (d.pendingCount?'　'+d.pendingCount+' 条待领取':'')));
                $('devices').append(button);
            }
            if(!total) $('devices').append(node('p','没有匹配的设备','empty'));
            if(keepTarget) return choose(preferred);
            const id=devices.find(d=>d.deviceId===preferred)?.deviceId || devices[0]?.deviceId;
            if(id) return choose(id);
            if(!pending && /^TC-[MW]-.{16}$/.test(q)) return choose(q);
            $('detail').replaceChildren(node('p','输入完整设备码，可向未登记设备下发。','empty'));
        } catch(e) {
            if(version===revision) $('detail').textContent='读取失败，请刷新';
            notify(e.message);
        }
    }
    $('search').onsubmit=e=>{e.preventDefault();offset=0;load();};
    $('pending').onchange=()=>{offset=0;load();};
    $('prev').onclick=()=>{offset-=limit;load();};
    $('next').onclick=()=>{offset+=limit;load();};
    $('refresh').onclick=()=>load(selected?.deviceId);
    $('cancel').onclick=()=>$('modal').close();
    $('modal').oncancel=e=>{if(busy) e.preventDefault();};
    function openOperation(type,grant) {
        const id=grant?.deviceId || selected.deviceId, revoke=type==='revoke', reset=type==='reset_collection';
        $('operation').reset();
        $('title').textContent=revoke?'撤销待领取记录':reset?'重置收藏图鉴':'下发抽卡次数';
        $('target').textContent=id;
        $('warning').textContent=revoke?'撤销 '+grant.grantId+'。已被客户端拉取的指令仍可能生效。':
            reset?'设备领取后将清空收藏、历史、保底和佩戴状态，无法撤回。重置后可独立免费首抽。':'设备下次同步时累加，领取后不能撤销。';
        $('give').hidden=revoke || reset;
        $('reset').hidden=!reset;
        $('memo').hidden=revoke;
        $('error').textContent='';
        $('submit').textContent=revoke?'确认撤销':reset?'确认重置':'确认下发';
        $('submit').className=reset || revoke?'danger':'primary';
        const key=crypto.randomUUID();
        let payload;
        $('operation').onsubmit=async e=>{
            e.preventDefault();
            if(busy) return;
            if(reset && $('confirm').value.trim().toUpperCase()!==id.slice(-6)) {
                $('error').textContent='请按设备码输入最后 6 位，包含连字符';
                return;
            }
            payload ??= revoke?{}:{deviceId:id,type,reason:$('reason').value.trim(),idempotencyKey:key,
                ...(reset?{clearTickets:$('clear').checked,confirmation:$('confirm').value.trim().toUpperCase()}:{amount:Number($('amount').value)})};
            busy=true;
            for(const input of $('operation').querySelectorAll('input,button')) input.disabled=true;
            $('error').textContent='提交中…';
            try {
                const data=await request(revoke?'grants/'+encodeURIComponent(grant.grantId)+'/revoke':'grants',payload);
                $('modal').close();
                notify(revoke?'已撤销':data.idempotentReplay?'已确认原记录，未重复下发':'已下发，等待设备领取');
                offset=0;
                if(location.hash==='#grants') await recent();
                else await load(id,true);
            } catch(e) {
                $('error').textContent=e.message+'。如结果不明，请在此重试或核对记录。';
                $('submit').textContent='重试原请求';
                if($('modal').open) $('cancel').disabled=$('submit').disabled=false;
                else notify(e.message);
            } finally {
                busy=false;
            }
        };
        for(const el of $('operation').querySelectorAll('input,button')) el.disabled=false;
        $('amount').disabled=revoke || reset;
        $('modal').showModal();
    }

    async function recent() {
        const v=++revision, box=$('ops-records');
        box.textContent='正在查询…';
        try {
            const {grants}=await request('grants?limit=100&status='+$('ops-status').value);
            if(v!==revision) return;
            box.replaceChildren();
            for(const grant of grants) {
                const row=node('div','','record');
                const device=action(grant.deviceId,()=>{
                    $('query').value=grant.deviceId;
                    $('pending').checked=false;
                    offset=0;
                    location.hash='devices';
                },'device-link');
                const title=grant.type==='draw_tickets'?'抽卡次数 +'+grant.amount:
                    '重置图鉴 · '+(grant.clearTickets?'清零次数':'保留次数');
                row.append(device,node('strong',title),node('em',statuses[grant.status],grant.status),
                    node('small',stamp(grant.createdAt)));
                if(grant.status==='pending') row.append(action('撤销',()=>openOperation('revoke',grant)));
                if(grant.reason) row.append(node('p',grant.reason));
                box.append(row);
            }
            if(!grants.length) box.textContent='暂无符合条件的记录';
        } catch(e) { if(v===revision) box.textContent=e.message; }
    }
    $('ops-status').onchange=recent;
    $('ops-reload').onclick=recent;
    function show(view) {
        revision++;
        if(view==='devices') load(selected?.deviceId);
        if(view==='grants') recent();
        if(view==='overview') {
            for(const [id,pending] of [['ops-devices',0],['ops-pending',1]]) {
                const v=revision;
                $(id).textContent='…';
                request('devices?limit=1&pending='+pending).then(data=>{
                    if(v===revision) $(id).textContent=data.total;
                }).catch(()=>{if(v===revision) $(id).textContent='不可用';});
            }
        }
    }
    function clear() {
        generation++;
        revision++;
        selected=null;
        offset=0;
        $('modal').close();
        $('operation').reset();
        $('search').reset();
        $('notice').hidden=true;
        for(const id of ['devices','detail','records','ops-records','ops-devices','ops-pending','ops-open']) {
            $(id).replaceChildren();
        }
    }
    return {show,clear};
})();
