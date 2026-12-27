/* Audience and ad measurement for the public site only (never the dashboard, the admin or the plate redirect).
   IDs live in content.js (tracking). Empty ID = that service is not loaded at all.
   No name, email, phone or address is ever sent: only pages, plan, quantity and amounts. */
(function(){
  'use strict';
  const T=(window.REVIEWLAH&&window.REVIEWLAH.tracking)||{};
  const metaId=/^\d{10,20}$/.test(T.metaPixelId||'')?T.metaPixelId:'';
  const gaId=/^G-[A-Z0-9]{6,14}$/.test(T.ga4Id||'')?T.ga4Id:'';
  const live=(T.hosts||[]).includes(location.hostname);
  const on=live&&Boolean(metaId||gaId);
  const PENDING='reviewlah-pending-order';
  const fromStripe=/^https:\/\/([a-z0-9-]+\.)*stripe\.com(\/|$)/.test(document.referrer);
  const load=src=>{const s=document.createElement('script');s.async=true;s.src=src;document.head.appendChild(s)};
  let gtag=()=>{},fbq=()=>{};

  if(on&&gaId){
    window.dataLayer=window.dataLayer||[];
    window.gtag=window.gtag||function(){window.dataLayer.push(arguments)};
    gtag=(...a)=>window.gtag(...a);
    gtag('js',new Date());
    gtag('config',gaId,{send_page_view:false,...(fromStripe?{ignore_referrer:true}:{})});
    load('https://www.googletagmanager.com/gtag/js?id='+gaId);
  }
  if(on&&metaId){
    if(!window.fbq){
      const n=window.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};
      window._fbq=window._fbq||n;n.push=n;n.loaded=true;n.version='2.0';n.queue=[];
      n.disablePushState=true;
      load('https://connect.facebook.net/en_US/fbevents.js');
    }
    fbq=(...a)=>window.fbq(...a);
    fbq('set','autoConfig',false,metaId); // no automatic reading of buttons and forms
    fbq('init',metaId);
  }

  const META={view_item:'ViewContent',add_to_cart:'AddToCart',begin_checkout:'InitiateCheckout',purchase:'Purchase'};
  const itemFor=o=>({item_id:o.plan==='none'?'plate-basic':'plate-pro',item_name:o.plan==='none'?'Review plate':'Review plate + Pro',item_variant:o.plan,price:o.quantity?o.value/o.quantity:o.value,quantity:o.quantity});

  /* o: {plan:'none'|'month'|'year', quantity, value (RM paid today), proValue (RM per period), id (order id)} */
  function commerce(event,o){
    if(!on)return;
    const item=itemFor(o);
    const ga={currency:'MYR',value:o.value,items:[item]};
    if(o.id)ga.transaction_id=o.id;
    gtag('event',event,ga);
    if(META[event]){
      const data={currency:'MYR',value:o.value,content_type:'product',content_ids:[item.item_id],content_name:item.item_name,num_items:o.quantity};
      fbq('track',META[event],data,o.id?{eventID:event+'-'+o.id}:undefined);
    }
  }

  // Coming back from the payment page is not a new visit source.
  let lastUrl=fromStripe?'':document.referrer;
  function page(route,title){
    if(!on)return;
    // The site uses #pages: report them as normal addresses, keeping ad parameters (utm, fbclid).
    const url=location.origin+route+location.search;
    gtag('event','page_view',{page_title:title,page_location:url,page_referrer:lastUrl});
    fbq('track','PageView');
    lastUrl=url;
  }

  /* Stripe takes the visitor away: keep the order in this browser, report it once on the way back. */
  function rememberOrder(o){try{localStorage.setItem(PENDING,JSON.stringify({...o,at:Date.now()}))}catch{}}
  function orderPaid(){
    let o=null;
    try{o=JSON.parse(localStorage.getItem(PENDING)||'null');localStorage.removeItem(PENDING)}catch{}
    if(!o||!o.id||Date.now()-o.at>864e5)return;
    commerce('purchase',o);
    if(on&&o.proValue){
      gtag('event','start_trial',{currency:'MYR',value:o.proValue,plan:o.plan});
      fbq('track','StartTrial',{currency:'MYR',value:o.proValue},{eventID:'trial-'+o.id});
    }
  }

  document.addEventListener('click',e=>{
    const a=on&&e.target.closest&&e.target.closest('a[href^="https://wa.me/"]');
    if(!a)return;
    gtag('event','contact_whatsapp',{method:'whatsapp'});
    fbq('track','Contact',{content_name:'WhatsApp'});
  });

  window.ReviewLahTrack={commerce,page,rememberOrder,orderPaid};
})();
