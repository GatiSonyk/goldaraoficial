const TRACKING = {
  ga4: 'G-TGK0SBQ67Y',
  googleAds: '',
  metaPixel: '1607294577443562',
};

const CAMPAIGN_KEYS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'gclid', 'gbraid', 'wbraid', 'fbclid'
];

function readQuery() {
  const p = new URLSearchParams(location.search);
  return Object.fromEntries(
    CAMPAIGN_KEYS.filter((key) => p.has(key)).map((key) => [key, p.get(key)])
  );
}

function persistCampaign() {
  const data = readQuery();
  if (Object.keys(data).length) localStorage.setItem('goldara_campaign', JSON.stringify(data));
}

function campaignData() {
  try {
    return JSON.parse(localStorage.getItem('goldara_campaign') || '{}');
  } catch {
    return {};
  }
}

function loadScript(src, id) {
  if (document.getElementById(id)) return;
  const script = document.createElement('script');
  script.async = true;
  script.src = src;
  script.id = id;
  document.head.appendChild(script);
}

function initGoogle() {
  if (!TRACKING.ga4) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function () {
    window.dataLayer.push(arguments);
  };
  loadScript(
    `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(TRACKING.ga4)}`,
    'goldara-ga4-script'
  );
  window.gtag('js', new Date());
  window.gtag('config', TRACKING.ga4, {
    send_page_view: true,
    transport_type: 'beacon',
  });
  if (TRACKING.googleAds) window.gtag('config', TRACKING.googleAds);
}

function initMeta() {
  if (!TRACKING.metaPixel || window.fbq) return;
  (function (f, b, e, v, n, t, s) {
    if (f.fbq) return;
    n = f.fbq = function () {
      n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
    };
    if (!f._fbq) f._fbq = n;
    n.push = n;
    n.loaded = true;
    n.version = '2.0';
    n.queue = [];
    t = b.createElement(e);
    t.async = true;
    t.src = v;
    s = b.getElementsByTagName(e)[0];
    s.parentNode.insertBefore(t, s);
  })(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');

  window.fbq('init', TRACKING.metaPixel);
  window.fbq('track', 'PageView');
}

const CONSENT_KEY = 'goldara_tracking_consent_v1';
function consentState(){try{return localStorage.getItem(CONSENT_KEY)}catch{return null}}
function allowed(){return consentState()==='accepted'}
let trackingStarted=false;
function initTracking() {
  if(!allowed() || trackingStarted) return;
  trackingStarted=true;
  try{persistCampaign()}catch{}
  initGoogle();
  initMeta();
}
function showConsent(){if(document.querySelector('#goldara-consent'))return;const panel=document.createElement('section');panel.id='goldara-consent';panel.setAttribute('aria-label','Preferências de cookies');panel.style.cssText='position:fixed;bottom:16px;left:16px;right:16px;max-width:600px;z-index:1000;border:1px solid #ddd;background:#fff;color:#202020;padding:16px;border-radius:12px;box-shadow:0 8px 36px #0003;font:14px/1.5 system-ui';const title=document.createElement('strong');title.textContent='Sua privacidade';const p=document.createElement('p');p.textContent='Usamos cookies necessários ao funcionamento. Se você permitir, também utilizaremos Google Analytics e Meta Pixel para mensurar resultados.';p.style.margin='8px 0';const link=document.createElement('a');link.href='/politica-de-privacidade/';link.textContent='Política de Privacidade';link.style.textDecoration='underline';const buttons=document.createElement('div');buttons.style.cssText='display:flex;gap:8px;flex-wrap:wrap;margin-top:12px';for(const [label,value] of [['Recusar opcionais','denied'],['Aceitar opcionais','accepted']]){const b=document.createElement('button');b.type='button';b.textContent=label;b.style.cssText='border:1px solid #b9ab8d;background:'+(value==='accepted'?'#d5b261':'#fff')+';color:#181818;padding:9px 13px;border-radius:7px;cursor:pointer;font-weight:600';b.addEventListener('click',()=>{const previous=consentState();try{localStorage.setItem(CONSENT_KEY,value);if(value==='denied'){localStorage.removeItem('goldara_campaign');for(const cookie of document.cookie.split(';')){const name=cookie.split('=')[0].trim();if(/^(_ga|_gid|_fbp|_fbc)/.test(name)){document.cookie=name+'=; Max-Age=0; path=/';document.cookie=name+'=; Max-Age=0; path=/; domain=.goldaraoficial.com.br'}}}}catch{}panel.remove();if(previous==='accepted'&&value==='denied')location.reload();else if(value==='accepted')initTracking()});buttons.append(b)}panel.append(title,p,link,buttons);document.body.append(panel)}
function initConsent(){document.querySelectorAll('.cookie-settings').forEach(b=>b.addEventListener('click',showConsent));if(!consentState())showConsent();if(!allowed()){try{localStorage.removeItem('goldara_campaign')}catch{}}initTracking()}

function whatsappUrl(message = 'Olá! Vim pelo site da Goldara e gostaria de atendimento.') {
  const data = campaignData();
  const extra = Object.entries(data)
    .filter(([key]) => key.startsWith('utm_'))
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  const query = encodeURIComponent(message);
  return extra
    ? `https://wa.me/5554996961875?text=${query}&${extra}`
    : `https://wa.me/5554996961875?text=${query}`;
}

function track(name, params = {}) {
  if(!allowed()) return;
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ event: name, ...params });

  if (typeof window.gtag === 'function') {
    window.gtag('event', name, params);
  }

  if (typeof window.fbq === 'function') {
    if (name === 'click_whatsapp') {
      window.fbq('track', 'Contact', params);
    } else if (name === 'view_content') {
      window.fbq('track', 'ViewContent', params);
    } else if (['view_item','add_to_cart','begin_checkout','purchase'].includes(name)) {
      const events={view_item:'ViewContent',add_to_cart:'AddToCart',begin_checkout:'InitiateCheckout',purchase:'Purchase'};
      window.fbq('track',events[name],{currency:params.currency,value:params.value,content_ids:(params.items||[]).map(i=>i.item_id),contents:(params.items||[]).map(i=>({id:i.item_id,quantity:i.quantity,item_price:i.price})),content_type:'product'},params.transaction_id?{eventID:params.transaction_id}:undefined);
    } else if (name === 'lead') {
      window.fbq('track', 'Lead', params);
    }
  }
}

function initMobileMenu() {
  const header = document.querySelector('.header');
  const button = document.querySelector('.menu');
  const mobileNav = document.querySelector('.mobile-nav');
  if (!header || !button || !mobileNav) return;

  const close = () => {
    header.classList.remove('menu-open');
    button.setAttribute('aria-expanded', 'false');
    mobileNav.setAttribute('aria-hidden', 'true');
  };

  button.addEventListener('click', () => {
    const open = !header.classList.contains('menu-open');
    header.classList.toggle('menu-open', open);
    button.setAttribute('aria-expanded', String(open));
    mobileNav.setAttribute('aria-hidden', String(!open));
  });

  mobileNav.querySelectorAll('a').forEach((link) => link.addEventListener('click', close));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
}

function initAnchorTracking() {
  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', () => {
      const target = link.getAttribute('href')?.replace('#', '') || 'top';
      track('navigation_click', {
        location: 'header',
        target,
        page_path: location.pathname,
      });
    });
  });
}

function initIpadAirAnimation() {
  const video = document.querySelector('[data-ipad-air-animation]');
  if (!video || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const art = video.closest('.ipad-air-art');
  const showPoster = () => art?.classList.remove('is-playing');

  video.addEventListener('playing', () => art?.classList.add('is-playing'));
  video.addEventListener('ended', showPoster);
  video.addEventListener('error', showPoster);

  const play = () => {
    const playback = video.play();
    if (playback && typeof playback.catch === 'function') playback.catch(() => {});
  };

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        play();
        observer.disconnect();
      }
    }, { threshold: 0.18, rootMargin: '0px 0px 80px 0px' });
    observer.observe(video);
  } else {
    play();
  }
}

function initAirpodsAnimation() {
  const video = document.querySelector('[data-airpods-animation]');
  if (!video || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const art = video.closest('.airpods-animation');
  video.addEventListener('playing', () => art?.classList.add('is-playing'));

  const play = () => {
    const playback = video.play();
    if (playback && typeof playback.catch === 'function') playback.catch(() => {});
  };

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        play();
        observer.disconnect();
      }
    }, { threshold: 0.12, rootMargin: '0px 0px 80px 0px' });
    observer.observe(video);
  } else {
    play();
  }
}

function hydrate() {
  initConsent();
  initMobileMenu();
  initAnchorTracking();
  initIpadAirAnimation();
  initAirpodsAnimation();

  document.querySelectorAll('[data-whatsapp]').forEach((a) => {
    a.href = whatsappUrl(a.dataset.whatsapp || undefined);
    a.addEventListener('click', () => {
      track('click_whatsapp', {
        location: a.dataset.location || 'site',
        page_path: location.pathname,
      });
    });
  });

  document.querySelectorAll('[data-track]').forEach((el) => {
    el.addEventListener('click', () => {
      track(el.dataset.track, {
        location: el.dataset.location || 'site',
        page_path: location.pathname,
      });
    });
  });

  if (allowed() && typeof window.fbq === 'function' && location.pathname !== '/' && !/^\/(loja|carrinho|checkout|pedido|politica|termos|privacidade|trocas)/.test(location.pathname)) {
    window.fbq('track', 'ViewContent', {
      content_name: document.title,
      content_type: 'page',
      page_path: location.pathname,
    });
  }
}

document.addEventListener('DOMContentLoaded', hydrate);
window.GoldaraTracking = {
  TRACKING,
  allowed,
  track,
  whatsappUrl,
  campaignData,
};
