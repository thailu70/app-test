(function (root) {
  'use strict';
  const esc = value => String(value ?? '—').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  const dateText = value => value && root.PassoEthiopianDateTime?.formatTimestamp(value) || String(value || '—');
  const money = value => value == null || value === '' ? '—' : 'ETB ' + Number(value).toLocaleString('en-ET', { maximumFractionDigits: 2 });
  const kinds = [
    ['customers', 'Customers'], ['taxi', 'Taxi trips'], ['group', 'Group travel'], ['cargo', 'Cargo']
  ];
  function markup() {
    return '<div id="admin-records-panel"><div class="records-toolbar"><div class="records-tabs" role="tablist" aria-label="Customer and service records">' +
      kinds.map(([key,label],i)=>'<button class="btn '+(i===0?'btn-primary':'btn-secondary')+'" type="button" role="tab" data-record-kind="'+key+'" aria-selected="'+(i===0)+'">'+label+'</button>').join('') +
      '</div><button class="btn btn-secondary" type="button" data-record-export>Export filtered CSV</button></div>' +
      '<form class="records-filters" data-record-filter><label>Search<input type="search" name="search" maxlength="120" placeholder="Name, phone, route or vehicle"></label>' +
      '<label>From date · ዓ.ም<input type="text" name="from" inputmode="numeric" placeholder="YYYY-MM-DD Ethiopian calendar"></label><label>To date · ዓ.ም<input type="text" name="to" inputmode="numeric" placeholder="YYYY-MM-DD Ethiopian calendar"></label>' +
      '<button class="btn btn-primary" type="submit">Apply filters</button><button class="btn btn-secondary" type="reset">Clear</button></form>' +
      '<p class="records-message" data-record-message role="status" aria-live="polite">Loading customer records…</p>' +
      '<div class="records-list" data-record-list></div><div class="records-pagination"><button class="btn btn-secondary" data-record-prev type="button">Previous</button>' +
      '<span data-record-page>Page 1</span><button class="btn btn-secondary" data-record-next type="button">Next</button></div>' +
      '<p class="records-note">Exports are CSV files that open in Excel. Sensitive exports are recorded in the admin audit log.</p></div>';
  }
  function contact(value, phone) { return '<div><dt>'+esc(value)+'</dt><dd>'+esc(phone)+'</dd></div>'; }
  function detailsFor(kind,row) {
    if (kind === 'customers') return '<dl class="record-facts">'+contact('Account',row.account_type)+contact('Phone',row.phone)+contact('Meter taxi trips',row.taxi_trips)+contact('Joined / first seen',dateText(row.joined_at))+contact('Last taxi trip',dateText(row.last_trip_at))+'</dl>';
    if (kind === 'taxi') return '<dl class="record-facts">'+contact('Passenger',row.passenger_name,row.passenger_phone)+contact('Driver',row.driver_name,row.driver_phone)+contact('Vehicle',row.vehicle_plate)+contact('Service / tier',row.service+' · '+row.tier)+contact('Fare',row.fareEtb == null ? row.estimatedFareEtb == null ? 'Not available' : 'Estimate '+money(row.estimatedFareEtb) : money(row.fareEtb))+contact('Distance',row.distanceKm == null ? '—' : Number(row.distanceKm).toFixed(1)+' km')+contact('Created',dateText(row.created_at))+contact('Started / completed',dateText(row.started_at)+' / '+dateText(row.completed_at))+'</dl>';
    return '<dl class="record-facts">'+contact('Customer',row.customer_name,row.customer_phone)+contact('Driver',row.driver_name,row.driver_phone)+contact('Vehicle',row.vehicle_type+' · '+(row.vehicle_plate||'Not assigned'))+contact(kind==='cargo'?'Cargo details':'Request details',row.details)+contact('Requested / travel date',dateText(row.travel_date))+contact('Quote / fare',money(row.quote_etb))+contact('People / quotes',row.people+' · '+(row.quote_count ?? '—'))+contact('Created',dateText(row.created_at))+'</dl>';
  }
  function card(kind,row) {
    const route = [row.origin,row.destination].filter(Boolean).join(' → ');
    const title = kind === 'customers' ? row.full_name : route || row.id;
    const sub = kind === 'customers' ? row.phone : [row.customer_name,row.customer_phone,row.vehicle_plate].filter(Boolean).join(' · ');
    const status = kind === 'customers' ? (row.account_type || 'CUSTOMER') : row.status;
    return '<article class="record-card"><div class="record-summary"><div><strong>'+esc(title)+'</strong><span>'+esc(sub||row.id)+'</span></div>'+
      '<span class="record-status">'+esc(status)+'</span><span class="record-date">'+esc(dateText(kind==='customers' ? row.last_trip_at||row.joined_at : row.created_at))+'</span></div>'+
      '<details><summary>View full details</summary>'+detailsFor(kind,row)+'</details></article>';
  }
  function mount({container,api,token,permissions=[],isActive=()=>true}) {
    const find = selector => container.querySelector(selector), form = find('[data-record-filter]');
    let kind='customers', page=1, total=0, pageSize=25, disposed=false, controller=null;
    const listeners=[];
    const on=(target,name,handler)=>{target.addEventListener(name,handler);listeners.push(()=>target.removeEventListener(name,handler));};
    function updateExportAccess(){const permission={customers:'customers.export',taxi:'trips.export',group:'trips.export',cargo:'cargo.export'}[kind];const allowed=permissions.includes('*')||permissions.includes(permission);const button=find('[data-record-export]');button.hidden=!allowed;button.title=allowed?'Download the filtered records':'Your administrator role does not include export access';}
    function query() { const data=new FormData(form), params=new URLSearchParams(); for(const key of ['search','from','to']) { let value=String(data.get(key)||'').trim(); if(value&&key!=='search'){const match=/^(\d{1,4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);const gregorian=match&&root.PassoEthiopianDateTime?.toGregorianDate(match[1],match[2],match[3]);if(!gregorian)throw Error('Enter a valid Ethiopian date as year-month-day.');value=gregorian;}if(value)params.set(key,value); } params.set('page',String(page));params.set('pageSize',String(pageSize));return params; }
    function active(){return !disposed&&isActive();}
    async function load(){
      if(!active())return; controller?.abort();const requestController=new AbortController();controller=requestController;const requestedKind=kind;find('[data-record-message]').textContent='Loading '+requestedKind+' records…';
      find('[data-record-list]').setAttribute('aria-busy','true');
      try { const result=await api('/api/admin/records/'+requestedKind+'?'+query(),{signal:requestController.signal}); if(!active()||controller!==requestController)return;
        const rows=Array.isArray(result.rows)?result.rows:[];total=Number(result.total)||0;pageSize=Number(result.pageSize)||pageSize;
        find('[data-record-list]').innerHTML=rows.length?rows.map(row=>card(requestedKind,row)).join(''):'<div class="records-empty">No matching records. Try a wider date range or clear the search.</div>';
        const pages=Math.max(1,Math.ceil(total/pageSize));find('[data-record-page]').textContent='Page '+page+' of '+pages+' · '+total.toLocaleString()+' records';
        find('[data-record-prev]').disabled=page<=1;find('[data-record-next]').disabled=page>=pages;
        find('[data-record-message]').textContent=total.toLocaleString()+' matching '+requestedKind+' record'+(total===1?'':'s')+'.';
      } catch(error){if(active()&&controller===requestController&&error.name!=='AbortError')find('[data-record-message]').textContent=error.message||'Records could not be loaded.';}
      finally {if(active()&&controller===requestController)find('[data-record-list]').removeAttribute('aria-busy');}
    }
    on(container,'click',event=>{
      const tab=event.target.closest('[data-record-kind]');if(tab){kind=tab.dataset.recordKind;page=1;updateExportAccess();container.querySelectorAll('[data-record-kind]').forEach(button=>{button.setAttribute('aria-selected',String(button===tab));button.classList.toggle('btn-primary',button===tab);button.classList.toggle('btn-secondary',button!==tab);});load();return;}
      if(event.target.closest('[data-record-prev]')){if(page>1){page--;load();}return;}
      if(event.target.closest('[data-record-next]')){if(page<Math.ceil(total/pageSize)){page++;load();}return;}
      if(event.target.closest('[data-record-export]'))download();
    });
    on(form,'submit',event=>{event.preventDefault();page=1;load();});
    on(form,'reset',()=>setTimeout(()=>{page=1;load();},0));
    async function download(){
      const button=find('[data-record-export]');button.disabled=true;
      const requestedKind=kind,params=query();
      try {const response=await fetch('/api/admin/exports/'+requestedKind+'?'+params,{headers:{Authorization:'Bearer '+(typeof token==='function'?token():token),Accept:'text/csv,application/json'},credentials:'same-origin',cache:'no-store'});
        if(!response.ok){let body={};try{body=await response.json();}catch(_){}throw Error(body.error||'The export could not be created.');}
        const blob=await response.blob(),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='passo-'+requestedKind+'-'+new Date().toISOString().slice(0,10)+'.csv';document.body.append(link);link.click();link.remove();URL.revokeObjectURL(url);
        if(active()&&kind===requestedKind)find('[data-record-message]').textContent='Filtered Excel-compatible CSV downloaded.';
      }catch(error){if(active()&&kind===requestedKind)find('[data-record-message]').textContent=error.message;}finally{button.disabled=false;}
    }
    updateExportAccess();load();return()=>{disposed=true;controller?.abort();listeners.forEach(fn=>fn());};
  }
  root.PassoAdminRecords={markup,mount};
})(typeof window==='undefined'?globalThis:window);
