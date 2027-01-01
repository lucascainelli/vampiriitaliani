// Genera le pagine articoli del sito Vampiri Italiani da file Markdown.
//
//   npm run build        → scrive nella radice del repository (sito vero)
//   npm run anteprima    → scrive in ./anteprima, includendo gli articoli di esempio
//
// Sorgenti:  contenuti/articoli/*.md  e  contenuti/articoli/img/*
// Risultato: articoli/ (elenco, articoli, categorie, tag, immagini), sitemap-articoli.xml,
//            articoli/feed.xml, articoli/ultimi.json, redirect-edg.txt
//            radio/index.html (dalle puntate in contenuti/radio.yml)

import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { Marked } from 'marked';
import sharp from 'sharp';

const SITO = 'https://vampiriitaliani.it';
const NOME = 'Vampiri Italiani';
const SRC = 'contenuti/articoli';

const args = process.argv.slice(2);
const conEsempi = args.includes('--con-esempi');
const chiaro = args.includes('--chiaro'); // corpo dell'articolo su pannello color pergamena
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : '.';
const OUT_ART = path.join(out, 'articoli');

// ---------- utilità ----------
const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const slugify = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const lista = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(String);
const dataIT = (d) => d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const dataISO = (d) => d.toISOString().slice(0, 10);
// impronta del contenuto: cambia l'indirizzo del CSS quando cambia il file, così i browser non tengono la versione vecchia
import crypto from 'node:crypto';
const versione = (file) => crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
const CSS_BASE = `/assets/base.css?v=${versione('assets/base.css')}`;
const CSS_ART = `/assets/articoli.css?v=${versione('assets/articoli.css')}`;
const scrivi = (file, testo) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, testo); };
const noTag = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
const taglia = (s, n) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '').replace(/[\s.,;:!?\-–—]+$/, '') + '…' : s);

// ---------- immagini ----------
const IMG_SRC = path.join(SRC, 'img');
const immagini = new Map(); // nome file → { base, w, h }
async function preparaImmagini() {
  if (!fs.existsSync(IMG_SRC)) return;
  for (const nome of fs.readdirSync(IMG_SRC)) {
    if (!/\.(jpe?g|png|webp)$/i.test(nome)) continue;
    const base = slugify(path.parse(nome).name);
    const img = sharp(path.join(IMG_SRC, nome), { failOn: 'none' }).rotate();
    const meta = await img.metadata();
    const w = meta.width, h = meta.height;
    for (const larg of [800, 1600]) {
      if (larg > w && larg !== 800) continue;
      await img.clone().resize({ width: Math.min(larg, w) }).webp({ quality: 78 })
        .toFile(path.join(OUT_ART, 'img', `${base}-${larg}.webp`));
    }
    await img.clone().resize({ width: Math.min(1600, w) }).jpeg({ quality: 80, mozjpeg: true })
      .toFile(path.join(OUT_ART, 'img', `${base}.jpg`));
    await img.clone().resize(1200, 630, { fit: 'cover' }).jpeg({ quality: 80 })
      .toFile(path.join(OUT_ART, 'img', `${base}-og.jpg`));
    immagini.set(nome, { base, w, h, larghe: w >= 1600 ? [800, 1600] : [800] });
  }
}

function pictureHTML(nome, alt, { eager = false, sizes = '(max-width: 780px) 100vw, 740px' } = {}) {
  const i = immagini.get(path.basename(nome));
  if (!i) return `<img src="${esc(nome)}" alt="${esc(alt)}" loading="lazy">`;
  const srcset = i.larghe.map((l) => `/articoli/img/${i.base}-${l}.webp ${Math.min(l, i.w)}w`).join(', ');
  return `<picture><source type="image/webp" srcset="${srcset}" sizes="${sizes}">` +
    `<img src="/articoli/img/${i.base}.jpg" alt="${esc(alt)}" width="${i.w}" height="${i.h}"${i.h > i.w * 1.1 ? ' class="ver"' : ''} ` +
    `${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async"></picture>`;
}

// ---------- video ----------
// Accetta link YouTube (watch, youtu.be, shorts, embed) e Vimeo. Restituisce l'HTML dell'incorporamento.
function videoHTML(url, titolo = 'Video') {
  url = String(url).trim();
  let src = '', verticale = false, m;
  if ((m = url.match(/youtube\.com\/shorts\/([\w-]{6,})/))) { src = `https://www.youtube-nocookie.com/embed/${m[1]}`; verticale = true; }
  else if ((m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/))([\w-]{6,})/))) src = `https://www.youtube-nocookie.com/embed/${m[1]}`;
  else if ((m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/))) src = `https://player.vimeo.com/video/${m[1]}`;
  if (!src) { console.warn(`! video non riconosciuto: ${url}`); return ''; }
  return `<div class="video${verticale ? ' verticale' : ''}"><iframe src="${src}" title="${esc(titolo)}" loading="lazy" ` +
    `allow="accelerometer; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`;
}

// ---------- markdown ----------
const marked = new Marked({
  gfm: true,
  renderer: {
    image({ href, title, text }) {
      const fig = pictureHTML(href, text);
      return `<figure>${fig}${title ? `<figcaption>${esc(title)}</figcaption>` : ''}</figure>`;
    },
    link({ href, title, tokens }) {
      const testo = this.parser.parseInline(tokens);
      const esterno = /^https?:\/\//i.test(href) && !href.startsWith(SITO);
      return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ''}${esterno ? ' target="_blank" rel="noopener"' : ''}>${testo}</a>`;
    },
  },
});

// ---------- lettura articoli ----------
// Pubblicazione: sempre alle 06:00 ora italiana del giorno scritto nell'articolo (l'ora eventuale nel file si ignora).
function uscitaAlle6(d) {
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 6);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Rome', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(t)).map((x) => [x.type, +x.value]));
  return new Date(t - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t));
}

function leggiArticoli() {
  const file = fs.readdirSync(SRC).filter((f) => f.endsWith('.md'));
  const articoli = [];
  for (const f of file) {
    const { data, content } = matter(fs.readFileSync(path.join(SRC, f), 'utf8'));
    if (data.bozza) continue;
    if (data.esempio && !conEsempi) continue;
    if (!data.titolo || !data.data) { console.warn(`! ${f}: mancano titolo o data, saltato`); continue; }
    const d = new Date(data.data);
    // programmato: con data futura l'articolo esce solo quando arriva il giorno (la rigenerazione giornaliera lo pubblica)
    if (!conEsempi && uscitaAlle6(d) > new Date()) { console.log(`· ${f}: programmato per ${data.data}, non ancora pubblicato`); continue; }
    const slug = data.slug ? slugify(data.slug) : slugify(path.parse(f).name.replace(/^\d{4}-\d{2}-\d{2}-?/, ''));
    const conVideo = content.replace(/^\{\{\s*video:\s*(\S+?)\s*\}\}\s*$/gm, (_, u) => `\n${videoHTML(u, data.titolo)}\n`);
    const html = marked.parse(conVideo).replace(/<p>(<figure>[\s\S]*?<\/figure>)<\/p>/g, '$1');
    const testoPuro = noTag(html);
    const categorie = lista(data.categorie).map((nome) => ({ nome, slug: slugify(nome) }));
    const tag = lista(data.tag).map((nome) => ({ nome, slug: slugify(nome) }));
    articoli.push({
      slug, titolo: String(data.titolo), data: d, categorie, tag, html,
      sommario: data.sommario ? String(data.sommario) : '',
      estratto: taglia(data.sommario ? String(data.sommario) : noTag(html.replace(/<h[1-6][\s\S]*?<\/h[1-6]>/g, '').replace(/<figure[\s\S]*?<\/figure>/g, '')), 190),
      copertina: data.copertina || '', didascaliaCopertina: data.didascalia_copertina ? String(data.didascalia_copertina) : '', altCopertina: data.alt_copertina || data.titolo,
      video: data.video || '', edgUrl: data.edg_url || '', minuti: Math.max(1, Math.round(testoPuro.split(' ').length / 200)),
      url: `/articoli/${slug}/`,
    });
  }
  const visti = new Set();
  for (const a of articoli) { if (visti.has(a.slug)) throw new Error(`Slug duplicato: ${a.slug}`); visti.add(a.slug); }
  return articoli.sort((a, b) => b.data - a.data);
}

// ---------- template ----------
const NAV = (attivo = 'articoli') => `<nav>
  <a href="/" class="nav-brand">Vampiri <span>Italiani</span></a>
  <ul class="nav-links" onclick="if(event.target.closest('a'))this.closest('nav').classList.remove('aperto')">
    <li><a href="/aderisci.html">Diventa Vampiro</a></li>
    <li><a href="/#manifesto">Manifesto</a></li>
    <li><a href="/#varieta">Varietà</a></li>
    <li><a href="/parole-aglio.html">Le Parole</a></li>
    <li><a href="/articoli/"${attivo === 'articoli' ? ' style="color:var(--gold)"' : ''}>Articoli</a></li>
    <li><a href="/radio/"${attivo === 'radio' ? ' style="color:var(--gold)"' : ''}>In radio</a></li>
    <li><a href="/custode.html">Covi</a></li>
    <li><a href="/#masterclass">Masterclass</a></li>
    <li><a href="/#fiere">Fiere</a></li>
    <li><a href="/cofanetto.html">Cofanetto</a></li>
    <li><a href="/#fondatore">Chi siamo</a></li>
  </ul>
  <div class="lang-switcher"><a href="/${attivo}/" class="active">IT</a><a href="/index_en.html">EN</a></div>
  <button type="button" class="nav-toggle" aria-label="Menu" aria-expanded="false" onclick="var n=this.closest('nav');this.setAttribute('aria-expanded',n.classList.toggle('aperto'))"><span></span><span></span><span></span></button>
</nav>`;

const FOOTER = `<footer>
  <div class="footer-logo">Vampiri Italiani <span style="font-size:0.5em; letter-spacing:0.15em; vertical-align:middle; opacity:0.75;">APS</span></div>
  <div class="footer-sub">Prima Associazione Italiana di Assaggiatori di Aglio · Est. 2026</div>
  <div class="footer-links">
    <a href="/">vampiriitaliani.it</a>
    <a href="/articoli/">Articoli</a>
    <a href="/radio/">In radio</a>
    <a href="https://www.errantedelgusto.it" target="_blank" rel="noopener">errantedelgusto.it</a>
    <a href="https://aglioteca.it" target="_blank" rel="noopener">Aglioteca, il negozio dell'aglio</a>
    <a href="/parole-aglio.html">Le Parole dell'Aglio</a>
  </div>
  <div class="footer-social">
    <a href="https://www.instagram.com/vampiriitaliani/" target="_blank" rel="noopener" aria-label="Instagram" title="Instagram"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077"/></svg></a>
    <a href="https://www.facebook.com/profile.php?id=61594282862310" target="_blank" rel="noopener" aria-label="Facebook" title="Facebook"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z"/></svg></a>
    <a href="https://www.youtube.com/@vampiriitaliani" target="_blank" rel="noopener" aria-label="YouTube" title="YouTube"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg></a>
    <a href="https://www.tiktok.com/@vampiri.italiani" target="_blank" rel="noopener" aria-label="TikTok" title="TikTok"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/></svg></a>
    <a href="https://open.spotify.com/show/5cseu67dwtxM3h27mSIdOa" target="_blank" rel="noopener" aria-label="Spotify" title="Spotify"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/></svg></a>
  </div>
  <div class="footer-copy">L'aglio non morde. Noi sì.</div>
<div class="barbaric" style="text-align:center;padding:14px 0 0;line-height:1;width:100%;flex-basis:100%;grid-column:1/-1"><svg viewBox="0 0 756 120" width="132" height="21" fill="currentColor" role="img" aria-label="Created by Barbaric" style="display:inline-block;max-width:100%;vertical-align:middle"><use href="/assets/barbaric.svg#f"/></svg></div>
</footer>`;

function pagina({ titolo, descrizione, url, corpo, og = `${SITO}/og-vampiri.jpg?v=3`, tipo = 'website', extraHead = '', sezione = 'articoli' }) {
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="UTF-8">
<script async src="https://www.googletagmanager.com/gtag/js?id=G-1MCWKGRL88"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag("js",new Date());(function(){var n=0,q=location.search;try{if(/[?&]noncontarmi=1/.test(q))localStorage.setItem("noncontarmi","1");if(/[?&]noncontarmi=0/.test(q))localStorage.removeItem("noncontarmi");n=localStorage.getItem("noncontarmi")}catch(e){}gtag("config","G-1MCWKGRL88",n?{traffic_type:"internal"}:{});if(/[?&]noncontarmi=[01]/.test(q))addEventListener("DOMContentLoaded",function(){var d=document.createElement("div");d.textContent=n?"Fatto: da questo browser le tue visite non vengono più contate.":"Da questo browser le tue visite tornano a essere contate.";d.style.cssText="position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#1d2a3a;color:#fff;padding:12px 18px;border-radius:10px;font:15px/1.4 system-ui,sans-serif;z-index:2147483647;max-width:90vw;text-align:center";document.body.appendChild(d);setTimeout(function(){d.remove()},7000)})})();</script>
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(titolo)}</title>
<meta name="description" content="${esc(descrizione)}">
<link rel="canonical" href="${SITO}${url}">
<link rel="alternate" type="application/rss+xml" title="${NOME} — Articoli" href="/articoli/feed.xml">
<meta property="og:type" content="${tipo}">
<meta property="og:locale" content="it_IT">
<meta property="og:site_name" content="${NOME}">
<meta property="og:title" content="${esc(titolo)}">
<meta property="og:description" content="${esc(descrizione)}">
<meta property="og:url" content="${SITO}${url}">
<meta property="og:image" content="${og}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${og}">
<link href="https://fonts.googleapis.com/css2?family=Cinzel+Decorative:wght@400;700;900&family=Cinzel:wght@400;600;700&family=EB+Garamond:ital,wght@0,400;0,500;1,400;1,500&family=Playfair+Display:ital,wght@0,700;0,900;1,400&display=swap" rel="stylesheet">
<link rel="stylesheet" href="${CSS_BASE}">
<link rel="stylesheet" href="${CSS_ART}">
${extraHead}
</head>
<body>
${NAV(sezione)}
${corpo}
${FOOTER}
<script>(function(){try{var q=new URLSearchParams(location.search).get('wab');if(q==='1')localStorage.setItem('wab','1');if(q==='0')localStorage.removeItem('wab');if(localStorage.getItem('wab')&&/Android/i.test(navigator.userAgent))document.querySelectorAll('.condividi .wa').forEach(function(a){a.href='intent://send/'+new URL(a.href).search+'#Intent;scheme=whatsapp;package=com.whatsapp.w4b;end';a.removeAttribute('target')})}catch(e){}})()</script>
<script async src="https://luca-scainelli.it/lancio.js?v=1"></script>
</body>
</html>
`;
}

const chipCat = (c) => `<a class="chip" href="/articoli/categoria/${c.slug}/">${esc(c.nome)}</a>`;

function cardHTML(a) {
  const img = a.copertina
    ? `<div class="card-img">${pictureHTML(a.copertina, a.altCopertina, { sizes: '(max-width: 780px) 100vw, 360px' })}</div>`
    : `<div class="card-img"></div>`;
  return `<a class="card" href="${a.url}">${img}<div class="card-body">
    <div class="card-meta">${dataIT(a.data)}${a.categorie[0] ? ' · ' + esc(a.categorie[0].nome) : ''}</div>
    <div class="card-title">${esc(a.titolo)}</div>
    <p class="card-excerpt">${esc(a.estratto)}</p></div></a>`;
}

function filtri(categorie, attiva) {
  const voci = [`<a href="/articoli/"${!attiva ? ' class="attivo"' : ''}>Tutti</a>`]
    .concat(categorie.map((c) => `<a href="/articoli/categoria/${c.slug}/"${attiva === c.slug ? ' class="attivo"' : ''}>${esc(c.nome)}</a>`));
  return `<div class="filtri">${voci.join('')}</div>`;
}

function elenco({ titolo, sottotitolo, eyebrow, articoli, categorie, attiva, url, descrizione }) {
  const corpo = `<main class="pagina"><div class="pagina-inner">
  <div class="section-eyebrow">${esc(eyebrow)}</div>
  <h1 class="section-title">${esc(titolo)}</h1>
  <p class="section-subtitle">${esc(sottotitolo)}</p>
  ${filtri(categorie, attiva)}
  ${articoli.length ? `<div class="griglia">${articoli.map(cardHTML).join('')}</div>` : '<p class="vuoto">Ancora nessun articolo.</p>'}
</div></main>`;
  return pagina({ titolo: `${titolo} — ${NOME}`, descrizione, url, corpo, og: `${SITO}/assets/og/articoli.jpg?v=3` });
}

function boxShare(a) {
  const url = encodeURIComponent(SITO + a.url), t = encodeURIComponent(a.titolo);
  return `<div class="condividi"><span>Condividi</span>
<a class="chip fb" href="https://www.facebook.com/sharer/sharer.php?u=${url}" target="_blank" rel="noopener">Facebook</a>
<a class="chip wa" href="https://wa.me/?text=${t}%20${url}" target="_blank" rel="noopener">WhatsApp</a>
<button type="button" class="chip copia" onclick="navigator.clipboard.writeText(location.href).then(()=>{this.textContent='Copiato!'})">Copia link</button>
</div>`;
}

function paginaArticolo(a, tutti) {
  const altri = tutti.filter((x) => x.slug !== a.slug).slice(0, 3);
  const og = a.copertina && immagini.get(path.basename(a.copertina))
    ? `${SITO}/articoli/img/${immagini.get(path.basename(a.copertina)).base}-og.jpg` : `${SITO}/og-vampiri.jpg?v=3`;
  const ld = {
    '@context': 'https://schema.org', '@type': 'Article', headline: a.titolo, description: a.estratto,
    datePublished: dataISO(a.data), image: og, inLanguage: 'it',
    author: { '@type': 'Person', name: 'Luca Scainelli' },
    publisher: { '@type': 'Organization', name: 'Vampiri Italiani APS', url: SITO },
    mainEntityOfPage: `${SITO}${a.url}`,
  };
  const cop = a.copertina ? `<figure class="copertina">${pictureHTML(a.copertina, a.altCopertina, { eager: true })}${a.didascaliaCopertina ? `<figcaption>${esc(a.didascaliaCopertina)}</figcaption>` : ''}</figure>` : '';
  const corpo = `<main class="pagina"><article class="articolo${chiaro ? ' chiaro' : ''}">
  <div class="briciole"><a href="/">Home</a> · <a href="/articoli/">Articoli</a>${a.categorie[0] ? ` · <a href="/articoli/categoria/${a.categorie[0].slug}/">${esc(a.categorie[0].nome)}</a>` : ''}</div>
  <h1>${esc(a.titolo)}</h1>
  <div class="articolo-meta"><time datetime="${dataISO(a.data)}">${dataIT(a.data)}</time><span class="sep">✦</span><span>Luca Scainelli</span><span class="sep">✦</span><span>${a.minuti} min di lettura</span></div>
  ${cop}
  <div class="pannello">
  ${a.video ? videoHTML(a.video, a.titolo) : ''}
  ${a.sommario ? `<p class="sommario">${esc(a.sommario)}</p>` : ''}
  <div class="testo">${a.html}</div>
  </div>
  ${a.categorie.length + a.tag.length ? `<div class="articolo-tag">${a.categorie.map(chipCat).join('')}${a.tag.map((t) => `<a class="chip" href="/articoli/tag/${t.slug}/">#${esc(t.nome)}</a>`).join('')}</div>` : ''}
  ${boxShare(a)}
  <div class="invito"><p>L'aglio si capisce assaggiandolo, e meglio in compagnia.</p><a class="btn-primary" href="/aderisci.html"><span>Diventa Vampiro</span></a></div>
</article>
${altri.length ? `<section class="altri"><h2>Altri articoli</h2><div class="griglia">${altri.map(cardHTML).join('')}</div></section>` : ''}
</main>`;
  return pagina({
    titolo: `${a.titolo} — ${NOME}`, descrizione: a.estratto, url: a.url, corpo, og, tipo: 'article',
    extraHead: `<meta property="article:published_time" content="${dataISO(a.data)}">\n<script type="application/ld+json">${JSON.stringify(ld)}</script>`,
  });
}

// ---------- radio ----------
// Le puntate stanno in contenuti/radio.yml (vedi LEGGIMI-radio.md). Più recenti in alto;
// quelle con data futura compaiono come «prossima puntata».
const RADIO_SRC = 'contenuti/radio.yml';

function leggiPuntate() {
  if (!fs.existsSync(RADIO_SRC)) return [];
  // il file è YAML puro: lo leggiamo con lo stesso motore di gray-matter
  const { data } = matter(`---\n${fs.readFileSync(RADIO_SRC, 'utf8')}\n---\n`);
  const puntate = [];
  for (const [i, p] of (data.puntate || []).entries()) {
    if (!p || p.bozza) continue;
    if (!p.titolo || !p.data) { console.warn(`! radio.yml, puntata ${i + 1}: mancano titolo o data, saltata`); continue; }
    const d = new Date(p.data);
    if (isNaN(d)) { console.warn(`! radio.yml, puntata ${i + 1}: data non valida (${p.data}), saltata`); continue; }
    puntate.push({
      titolo: String(p.titolo), data: d, descrizione: p.descrizione ? String(p.descrizione).trim() : '',
      link: p.link ? String(p.link).trim() : '',
      ora: p.ora ? String(p.ora).trim() : '',
      foto: p.foto ? String(p.foto).trim() : '',
    });
  }
  // senza «foto»: ogni puntata prende dalla scorta la prima non ancora usata, in ordine di data
  const SCORTA = 'assets/radio/scorta';
  const libere = fs.existsSync(SCORTA)
    ? fs.readdirSync(SCORTA).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort().map((f) => `/${SCORTA}/${f}`).filter((f) => !puntate.some((p) => p.foto === f))
    : [];
  for (const p of [...puntate].sort((a, b) => a.data - b.data)) if (!p.foto) p.foto = libere.shift() || '';
  return puntate.sort((a, b) => b.data - a.data);
}

function puntataHTML(p, futura) {
  const ascolta = p.link
    ? `<a class="btn-primary" href="${esc(p.link)}" target="_blank" rel="noopener"><span>${futura ? 'Vai alla pagina' : 'Ascolta la puntata'}</span></a>`
    : '';
  return `<article class="puntata${futura ? ' futura' : ''}">
    ${p.foto ? `<img class="puntata-foto" src="${esc(p.foto)}" alt="" loading="lazy">` : ''}
    <div class="puntata-data"><time datetime="${dataISO(p.data)}">${futura ? 'In onda il ' : ''}${dataIT(p.data)}</time>${futura && p.ora ? ` · ore ${esc(p.ora)}` : ''}</div>
    <div class="puntata-corpo">
      <h2 class="puntata-titolo">${esc(p.titolo)}</h2>
      ${p.descrizione ? `<p class="puntata-testo">${esc(p.descrizione)}</p>` : ''}
      ${ascolta}
    </div>
  </article>`;
}


// microfono della testata «In radio» (stesso disegno del cartello Instagram)
const MICROFONO = `<svg class="radio-mic" viewBox="0 0 440 500" aria-hidden="true">
  <defs>
    <pattern id="mic-grata" width="12" height="12" patternUnits="userSpaceOnUse"><rect width="12" height="12" fill="#c99a45"/><path d="M0 0H12M0 0V12" stroke="#8a6224" stroke-width="2"/></pattern>
    <linearGradient id="mic-luce" x1="0" x2="1"><stop offset="0" stop-color="#f3d488" stop-opacity=".55"/><stop offset=".5" stop-color="#f3d488" stop-opacity="0"/><stop offset="1" stop-color="#5a3a10" stop-opacity=".35"/></linearGradient>
  </defs>
  <g fill="none" stroke-linecap="butt">
    <path d="M45 50 Q0 140 45 230" stroke="#7a1616" stroke-width="10"/>
    <path d="M90 72 Q60 140 90 208" stroke="#b42222" stroke-width="10"/>
    <path d="M395 50 Q440 140 395 230" stroke="#7a1616" stroke-width="10"/>
    <path d="M350 72 Q380 140 350 208" stroke="#b42222" stroke-width="10"/>
  </g>
  <rect x="143" y="2" width="154" height="280" rx="77" fill="url(#mic-grata)" stroke="#f3d488" stroke-width="4"/>
  <rect x="143" y="2" width="154" height="280" rx="77" fill="url(#mic-luce)"/>
  <rect x="125" y="132" width="190" height="30" rx="6" fill="#070707" stroke="#e9c46a" stroke-width="3"/>
  <path d="M93 136 V200 A127 127 0 0 0 347 200 V136" fill="none" stroke="#e9c46a" stroke-width="16"/>
  <rect x="211" y="320" width="18" height="146" fill="#e9c46a"/>
  <rect x="120" y="460" width="200" height="22" rx="11" fill="#e9c46a"/>
</svg>`;

function paginaRadio(puntate) {
  const oggi = new Date(); oggi.setUTCHours(0, 0, 0, 0);
  const future = puntate.filter((p) => p.data > oggi).reverse(); // la più vicina per prima
  const passate = puntate.filter((p) => p.data <= oggi);
  const GIORNI = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];
  const quando = future.length
    ? `Prossima puntata · ${GIORNI[future[0].data.getUTCDay()]} ${dataIT(future[0].data).replace(/ \d{4}$/, '')}${future[0].ora ? ` · ore ${esc(future[0].ora)}` : ''}`
    : 'Una puntata ogni settimana';
  const corpo = `<main class="pagina"><div class="pagina-inner radio">
  <header class="radio-testa">
    <div class="radio-cartello">
      ${MICROFONO}
      <div class="radio-eyebrow">L'aglio in onda</div>
      <h1 class="radio-titolo">In radio</h1>
      <p class="radio-programma">Segreti in Tavola</p>
      <p class="radio-emittente"><a href="https://www.dimensionesuonosoft.it/" target="_blank" rel="noopener">Radio Dimensione Suono Soft</a></p>
      <div class="radio-filetto"></div>
      <p class="radio-quando">${quando}</p>
      <p class="radio-firma">Vampiri <span>Italiani</span></p>
    </div>
    <p class="radio-intro">Luca Scainelli racconta l'aglio italiano a Francesca Romana Barberini, una puntata alla volta. Qui trovi tutte le puntate da riascoltare.</p>
  </header>
  ${future.length ? `<section class="puntate-gruppo"><h2 class="puntate-etichetta">Prossima puntata</h2>${future.map((p) => puntataHTML(p, true)).join('')}</section>` : ''}
  ${passate.length
    ? `<section class="puntate-gruppo">${future.length ? '<h2 class="puntate-etichetta">Da riascoltare</h2>' : ''}${passate.map((p) => puntataHTML(p, false)).join('')}</section>`
    : '<p class="vuoto">Presto la prima puntata.</p>'}
</div></main>`;
  return pagina({
    titolo: `In radio — ${NOME}`, url: '/radio/', corpo, sezione: 'radio', og: `${SITO}/assets/og/radio.jpg?v=3`,
    descrizione: "Le puntate di Luca Scainelli e dei Vampiri Italiani a Segreti in Tavola su Radio Dimensione Suono Soft: l'aglio raccontato in radio.",
  });
}

// ---------- feed, sitemap, json, redirect ----------
function feedXML(articoli) {
  const voci = articoli.slice(0, 20).map((a) => `  <item>
    <title>${esc(a.titolo)}</title>
    <link>${SITO}${a.url}</link>
    <guid isPermaLink="true">${SITO}${a.url}</guid>
    <pubDate>${a.data.toUTCString()}</pubDate>
    <description>${esc(a.estratto)}</description>
  </item>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>${NOME} — Articoli</title>
  <link>${SITO}/articoli/</link>
  <description>Articoli dei Vampiri Italiani, prima associazione italiana di assaggiatori di aglio.</description>
  <language>it</language>
${voci}
</channel></rss>
`;
}

function sitemapXML(articoli, categorie, tag, puntate = []) {
  const u = (loc, lastmod) => `  <url><loc>${SITO}${loc}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`;
  const righe = [u('/articoli/', articoli[0] && dataISO(articoli[0].data))]
    .concat(articoli.map((a) => u(a.url, dataISO(a.data))))
    .concat(categorie.map((c) => u(`/articoli/categoria/${c.slug}/`)))
    .concat(tag.map((t) => u(`/articoli/tag/${t.slug}/`)))
    .concat(puntate.length ? [u('/radio/', dataISO(puntate.find((p) => p.data <= new Date())?.data || puntate[puntate.length - 1].data))] : []);
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${righe.join('\n')}
</urlset>
`;
}

// ---------- main ----------
async function main() {
  fs.rmSync(OUT_ART, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT_ART, 'img'), { recursive: true });
  if (out !== '.') { // anteprima: porta con sé gli stili
    fs.cpSync('assets', path.join(out, 'assets'), { recursive: true });
  }
  await preparaImmagini();
  const articoli = leggiArticoli();

  const mappa = (chiave) => {
    const m = new Map();
    for (const a of articoli) for (const x of a[chiave]) if (!m.has(x.slug)) m.set(x.slug, x);
    return [...m.values()].sort((p, q) => p.nome.localeCompare(q.nome, 'it'));
  };
  const categorie = mappa('categorie');
  const tag = mappa('tag');

  scrivi(path.join(OUT_ART, 'index.html'), elenco({
    eyebrow: 'Dal Covo', titolo: 'Articoli', sottotitolo: "Indagini sensoriali, storie e metodo dell'aglio",
    articoli, categorie, attiva: '', url: '/articoli/',
    descrizione: "Gli articoli dei Vampiri Italiani: indagini sensoriali, storie e metodo per assaggiare l'aglio.",
  }));
  for (const c of categorie) {
    scrivi(path.join(OUT_ART, 'categoria', c.slug, 'index.html'), elenco({
      eyebrow: 'Categoria', titolo: c.nome, sottotitolo: `Articoli in «${c.nome}»`,
      articoli: articoli.filter((a) => a.categorie.some((x) => x.slug === c.slug)), categorie, attiva: c.slug,
      url: `/articoli/categoria/${c.slug}/`, descrizione: `Articoli dei Vampiri Italiani nella categoria ${c.nome}.`,
    }));
  }
  for (const t of tag) {
    scrivi(path.join(OUT_ART, 'tag', t.slug, 'index.html'), elenco({
      eyebrow: 'Tag', titolo: `#${t.nome}`, sottotitolo: `Articoli con il tag «${t.nome}»`,
      articoli: articoli.filter((a) => a.tag.some((x) => x.slug === t.slug)), categorie, attiva: '',
      url: `/articoli/tag/${t.slug}/`, descrizione: `Articoli dei Vampiri Italiani con il tag ${t.nome}.`,
    }));
  }
  for (const a of articoli) scrivi(path.join(OUT_ART, a.slug, 'index.html'), paginaArticolo(a, articoli));

  scrivi(path.join(OUT_ART, 'feed.xml'), feedXML(articoli));
  const puntate = leggiPuntate();
  scrivi(path.join(out, 'radio', 'index.html'), paginaRadio(puntate));
  scrivi(path.join(out, 'sitemap-articoli.xml'), sitemapXML(articoli, categorie, tag, puntate));
  scrivi(path.join(OUT_ART, 'ultimi.json'), JSON.stringify(articoli.slice(0, 3).map((a) => ({
    titolo: a.titolo, url: a.url, data: dataISO(a.data), dataIT: dataIT(a.data), estratto: a.estratto,
    immagine: a.copertina && immagini.get(path.basename(a.copertina)) ? `/articoli/img/${immagini.get(path.basename(a.copertina)).base}-800.webp` : '',
  })), null, 1));
  const redirect = articoli.filter((a) => a.edgUrl).map((a) => `${a.edgUrl}\t${SITO}${a.url}`);
  scrivi(path.join(out, 'redirect-edg.txt'), redirect.join('\n') + (redirect.length ? '\n' : ''));
  const htaccess = articoli.filter((a) => a.edgUrl).map((a) => `Redirect 301 ${new URL(a.edgUrl).pathname} ${SITO}${a.url}`);
  scrivi(path.join(out, 'redirect-edg.htaccess'), htaccess.join('\n') + (htaccess.length ? '\n' : ''));

  console.log(`✓ ${puntate.length} puntate radio → radio/index.html`);
  console.log(`✓ ${articoli.length} articoli, ${categorie.length} categorie, ${tag.length} tag → ${path.resolve(out)}`);
  if (redirect.length) console.log(`✓ ${redirect.length} redirect per EDG in redirect-edg.txt`);
}
main().catch((e) => { console.error(e); process.exit(1); });
