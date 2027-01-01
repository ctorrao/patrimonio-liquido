"use strict";
/* Património Líquido — dados locais (IndexedDB), sincronização manual
   opcional para a pasta oculta da aplicação no Google Drive.
   Nenhum dado pessoal ou financeiro está no código. */

const TIPOS = {
  "conta":            { nome: "Conta bancária",    lado: "ativo" },
  "poupanca":         { nome: "Poupança / depósito", lado: "ativo" },
  "investimento":     { nome: "Investimento",      lado: "ativo" },
  "imovel":           { nome: "Imóvel",            lado: "ativo" },
  "outro-ativo":      { nome: "Outro ativo",       lado: "ativo" },
  "credito-habitacao":{ nome: "Crédito habitação", lado: "passivo" },
  "credito-pessoal":  { nome: "Crédito pessoal",   lado: "passivo" },
  "cartao":           { nome: "Cartão de crédito", lado: "passivo" },
  "outra-divida":     { nome: "Outra dívida",      lado: "passivo" }
};
const MOEDAS = ["EUR","USD","GBP","CHF","SEK","NOK","DKK","PLN","CAD","AUD","JPY"];
const DIA = 86400000;

let estado = { itens: [], retratos: [], fire: null };
let meta = { ultimoSync: null, driveFileId: null, ocultar: false, taxas: null };
let taxas = { EUR: 1 };        // 1 EUR = taxas[moeda] unidades da moeda
let taxasData = null, taxasFonte = null;
let itemEmEdicao = null, importacaoPendente = [];
let aSincronizar = false;
let cloudPending = null; // null = ainda não verificado nesta sessão
let ultimoRemoto = null;

/* ---------- utilidades ---------- */
const $ = (s) => document.querySelector(s);
const eur = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR", useGrouping: "always" });
function fmtEUR(v) { return meta.ocultar ? "•••• €" : eur.format(v); }
function fmtMoeda(v, m) {
  if (meta.ocultar) return "••••";
  try { return new Intl.NumberFormat("pt-PT", { style: "currency", currency: m, useGrouping: "always" }).format(v); }
  catch { return v.toFixed(2) + " " + m; }
}
function parseNumero(txt) {
  if (typeof txt === "number") return txt;
  let s = String(txt || "").trim().replace(/\s/g, "").replace(/[€$£]/g, "");
  if (!s) return NaN;
  if (s.includes(",") && s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");
  else if (s.includes(",")) s = s.replace(",", ".");
  return Number(s);
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 9); }
function hojeISO() { return new Date().toISOString().slice(0, 10); }
function mensagem(txt) {
  const el = $("#mensagem"); el.textContent = txt; el.classList.add("mostrar");
  clearTimeout(mensagem._t); mensagem._t = setTimeout(() => el.classList.remove("mostrar"), 3400);
}
function escapar(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- IndexedDB ---------- */
function abrirBD() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("patrimonio-liquido", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("estado");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function bdLer(chave) {
  const bd = await abrirBD();
  return new Promise((res, rej) => {
    const q = bd.transaction("estado").objectStore("estado").get(chave);
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
}
async function bdGravar(chave, valor) {
  const bd = await abrirBD();
  return new Promise((res, rej) => {
    const q = bd.transaction("estado", "readwrite").objectStore("estado").put(valor, chave);
    q.onsuccess = () => res(); q.onerror = () => rej(q.error);
  });
}
async function guardar() { await bdGravar("dados", estado); await bdGravar("meta", meta); }

/* ---------- taxas de câmbio (BCE) ---------- */
async function carregarTaxas() {
  if (meta.taxas && meta.taxas.valores) {
    taxas = meta.taxas.valores; taxasData = meta.taxas.data; taxasFonte = "cache";
  }
  try {
    const resp = await fetch("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml");
    if (!resp.ok) throw new Error(resp.status);
    const xml = new DOMParser().parseFromString(await resp.text(), "text/xml");
    const cubo = xml.querySelector("Cube[time]");
    const valores = { EUR: 1 };
    xml.querySelectorAll("Cube[currency]").forEach((c) => {
      valores[c.getAttribute("currency")] = Number(c.getAttribute("rate"));
    });
    taxas = valores; taxasData = cubo ? cubo.getAttribute("time") : hojeISO(); taxasFonte = "BCE";
    meta.taxas = { valores, data: taxasData };
    await bdGravar("meta", meta);
  } catch { /* mantém cache, se existir */ }
}
function emEUR(item) {
  const taxa = taxas[item.moeda];
  if (!taxa) return null;
  const total = item.saldo / taxa;
  return item.conjunto ? total / 2 : total;
}

/* ---------- cálculos ---------- */
function totais() {
  let ativos = 0, dividas = 0, semTaxa = 0;
  for (const it of estado.itens) {
    if (it.apagado) continue;
    const v = emEUR(it);
    if (v === null) { semTaxa++; continue; }
    if (TIPOS[it.tipo]?.lado === "passivo") dividas += v; else ativos += v;
  }
  return { ativos, dividas, liquido: ativos - dividas, semTaxa };
}
function itensAtivos() { return estado.itens.filter((i) => !i.apagado); }
function retratosAtivos() {
  return estado.retratos.filter((r) => !r.apagado)
    .sort((a, b) => a.data.localeCompare(b.data));
}

/* ---------- desenho ---------- */
function desenhar() {
  const t = totais();
  $("#valor-liquido").textContent = fmtEUR(t.liquido);
  $("#valor-ativos").textContent = fmtEUR(t.ativos);
  $("#valor-dividas").textContent = fmtEUR(t.dividas);
  const imoveis = itensAtivos().filter((i) => i.tipo === "imovel")
    .reduce((s, i) => s + (emEUR(i) || 0), 0);
  $("#valor-sem-imoveis").textContent = fmtEUR(t.liquido - imoveis);
  $("#btn-ocultar").innerHTML = meta.ocultar
    ? '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M7 10V7a5 5 0 0 1 10 0v3" fill="none" stroke="#d8b36a" stroke-width="2.2"/><rect x="4.5" y="10" width="15" height="10.5" rx="2.5" fill="#d8b36a"/><text x="12" y="18.6" text-anchor="middle" font-size="9.5" font-weight="700" fill="#17130a" font-family="system-ui,sans-serif">$</text></svg>'
    : '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M7 10V7a5 5 0 0 1 9.6-1.6" fill="none" stroke="#9aa3b2" stroke-width="2.2"/><rect x="4.5" y="10" width="15" height="10.5" rx="2.5" fill="#9aa3b2"/><text x="12" y="18.6" text-anchor="middle" font-size="9.5" font-weight="700" fill="#171a21" font-family="system-ui,sans-serif">$</text></svg>';
  $("#btn-ocultar").title = meta.ocultar ? "Mostrar valores" : "Esconder valores";
  $("#btn-ocultar").setAttribute("aria-label", meta.ocultar ? "Mostrar valores" : "Esconder valores");

  const retratos = retratosAtivos();
  const ultimo = retratos[retratos.length - 1];
  if (ultimo) {
    const dif = Math.round((t.liquido - ultimo.liquido) * 100) / 100;
    if (Math.abs(dif) < 0.05) { // tolera arredondamentos de cêntimos (ex.: itens conjuntos)
      $("#variacao").textContent = ultimo.data === hojeISO()
        ? "Sem alterações desde o retrato de hoje."
        : `Sem alterações desde o retrato de ${ultimo.data}.`;
    } else {
      const pct = ultimo.liquido !== 0 ? (dif / Math.abs(ultimo.liquido)) * 100 : 0;
      const classe = dif > 0 ? "sobe" : "desce";
      const sinal = dif > 0 ? "+" : "−";
      $("#variacao").innerHTML =
        `<span class="${classe}">${sinal}${fmtEUR(Math.abs(dif))} (${sinal}${Math.abs(pct).toFixed(1).replace(".", ",")}%)</span>` +
        ` desde o retrato de ${escapar(ultimo.data)}`;
    }
  } else {
    $("#variacao").textContent = itensAtivos().length
      ? "Guarda um retrato para começares a ver a evolução." : "";
  }

  const usadas = [...new Set(itensAtivos().map((i) => i.moeda).filter((m) => m !== "EUR"))];
  let info = "";
  if (usadas.length && taxasData) {
    info = "Taxas do BCE de " + taxasData + (taxasFonte === "cache" ? " (guardadas; sem ligação)" : "") +
      ": " + usadas.map((m) => taxas[m] ? `1 € = ${taxas[m]} ${m}` : `${m} sem taxa`).join(" · ");
  }
  if (t.semTaxa) info += (info ? " " : "") + t.semTaxa + " item(ns) sem taxa de câmbio — fora dos totais.";
  $("#taxas-info").textContent = info;

  desenharItens(t);
  desenharDistribuicao(t);
  desenharGrafico(retratos);
  desenharGraficos(retratos);
  desenharFire(t);
  desenharRetratos(retratos);
  // Sem Client ID configurado, a lógica de sync não aparece:
  // badges escondidos e botão de sync bloqueado.
  const syncConfigurado = !!clientIdGoogle();
  const up = syncConfigurado ? pendentesLocais() : 0;
  const down = syncConfigurado && cloudPending > 0 ? cloudPending : 0;
  const badgeUp = $("#sync-badge-up"), badgeDown = $("#sync-badge-down");
  badgeUp.hidden = up === 0;
  badgeUp.textContent = up > 0 ? "↑" + up : "";
  badgeDown.hidden = down === 0;
  badgeDown.textContent = down > 0 ? "↓" + down : "";
  const btnSync = $("#btn-sync");
  btnSync.disabled = !syncConfigurado || aSincronizar;
  const bits = [];
  if (up > 0) bits.push("↑ " + up + " por enviar");
  if (down > 0) bits.push("↓ " + down + " no Drive por receber");
  btnSync.title = !syncConfigurado
    ? "Sincronização não configurada (falta o Client ID em Configurações → Google Drive)"
    : bits.length
      ? "Sincronizar com o Google Drive (" + bits.join(" · ") + ")"
      : "Sincronizar com o Google Drive";
  const partes = [!syncConfigurado
    ? "Sincronização não configurada: falta o Client ID em Configurações → Google Drive."
    : meta.ultimoSync
      ? "Última sincronização: " + new Date(meta.ultimoSync).toLocaleString("pt-PT") + "."
      : "Ainda sem sincronização com o Google Drive."];
  if (up > 0) partes.push("↑ " + up + " alteração(ões) locais por enviar.");
  if (down > 0) partes.push("↓ " + down + " alteração(ões) no Drive por receber.");
  $("#sync-info").textContent = partes.join(" ");
}

function desenharItens() {
  const caixa = $("#lista-itens");
  const itens = itensAtivos();
  $("#vazio").hidden = itens.length > 0;
  let html = "";
  for (const lado of ["ativo", "passivo"]) {
    const doLado = itens.filter((i) => TIPOS[i.tipo]?.lado === lado);
    if (!doLado.length) continue;
    const subtotal = doLado.reduce((s, i) => s + (emEUR(i) ?? 0), 0);
    html += `<p class="grupo-titulo"><span>${lado === "ativo" ? "Ativos" : "Dívidas"}</span><span>${fmtEUR(subtotal)}</span></p>`;
    for (const it of doLado.sort((a, b) => (emEUR(b) ?? 0) - (emEUR(a) ?? 0))) {
      const v = emEUR(it);
      const dias = Math.floor((Date.now() - it.atualizadoEm) / DIA);
      const quando = dias <= 0 ? "hoje" : dias === 1 ? "ontem" : `há ${dias} dias`;
      const detalhes = [TIPOS[it.tipo].nome, it.instituicao,
        dias >= 30 ? `<span class="velho">atualizado ${quando}</span>` : `atualizado ${quando}`]
        .filter(Boolean).join(" · ");
      html += `<div class="item" data-id="${it.id}" role="button" tabindex="0">
        <div class="nome"><b><span class="nome-texto">${escapar(it.nome)}</span>${it.conjunto ? '<span class="etiqueta">conjunto</span>' : ""}</b>
        <small>${detalhes}</small></div>
        <div class="montante">${v === null ? "sem taxa" : fmtEUR(v)}
        <small>${fmtMoeda(it.saldo, it.moeda)}${it.conjunto ? " no total" : ""}</small></div></div>`;
    }
  }
  caixa.innerHTML = html;
  caixa.querySelectorAll(".item").forEach((el) => {
    el.addEventListener("click", () => abrirItem(el.dataset.id));
  });
}

function desenharDistribuicao(t) {
  const seccao = $("#seccao-distribuicao");
  const porTipo = {};
  for (const it of itensAtivos()) {
    if (TIPOS[it.tipo]?.lado !== "ativo") continue;
    const v = emEUR(it); if (v === null) continue;
    porTipo[it.tipo] = (porTipo[it.tipo] || 0) + v;
  }
  const entradas = Object.entries(porTipo).filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1]);
  seccao.hidden = entradas.length === 0 || t.ativos <= 0;
  if (seccao.hidden) return;
  $("#distribuicao").innerHTML = entradas.map(([tipo, v]) => {
    const pct = (v / t.ativos) * 100;
    return `<div class="barra-linha"><span>${TIPOS[tipo].nome}</span>
      <span class="barra"><i style="width:${pct.toFixed(1)}%"></i></span>
      <span class="pct">${pct.toFixed(1).replace(".", ",")}%</span></div>`;
  }).join("");
}

function desenharGrafico(retratos) {
  const seccao = $("#seccao-grafico");
  seccao.hidden = retratos.length < 2;
  if (seccao.hidden) return;
  const W = 560, H = 190, M = 14;
  const valores = retratos.map((r) => r.liquido);
  let min = Math.min(...valores), max = Math.max(...valores);
  if (min === max) { min -= 1; max += 1; }
  const t0 = new Date(retratos[0].data + "T00:00:00").getTime();
  const t1 = new Date(retratos[retratos.length - 1].data + "T00:00:00").getTime();
  const x = (i) => M + ((new Date(retratos[i].data + "T00:00:00").getTime() - t0) / Math.max(t1 - t0, 1)) * (W - 2 * M);
  const y = (v) => H - 26 - ((v - min) / (max - min)) * (H - 52);
  const pontos = valores.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${M},${H - 26} ${pontos} ${W - M},${H - 26}`;
  const passoBruto = (max - min) / 4;
  const magnitude = Math.pow(10, Math.floor(Math.log10(passoBruto)));
  const passo = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((p) => p >= passoBruto) || magnitude * 10;
  let referencias = "";
  for (let v = Math.ceil(min / passo) * passo; v <= max; v += passo) {
    referencias += `<line x1="${M}" y1="${y(v)}" x2="${W - M}" y2="${y(v)}" stroke="#3a4152" stroke-dasharray="5 4"></line>
      <text x="${M}" y="${y(v) - 4}">${meta.ocultar ? "••••" : escapar(eur.format(v))}</text>`;
  }
  $("#grafico").innerHTML =
    `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Evolução do património líquido">
      ${referencias}
      <polygon points="${area}" fill="rgba(216,179,106,.14)"></polygon>
      <polyline points="${pontos}" fill="none" stroke="#d8b36a" stroke-width="2.5" stroke-linejoin="round"></polyline>
      ${valores.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="3.5" fill="#d8b36a"></circle>`).join("")}
      ${(() => {
        const ano0 = new Date(t0).getFullYear(), ano1 = new Date(t1).getFullYear();
        const passoAnos = ano1 - ano0 <= 3 ? 1 : ano1 - ano0 <= 8 ? 2 : 5;
        let marcas = "";
        for (let a = ano0; a <= ano1; a += passoAnos) {
          const tx = M + ((new Date(a, 0, 1).getTime() - t0) / Math.max(t1 - t0, 1)) * (W - 2 * M);
          if (tx < M || tx > W - M) continue;
          marcas += `<line x1="${tx}" y1="${H - 26}" x2="${tx}" y2="14" stroke="#232833"></line>
            <text x="${tx}" y="${H - 6}" text-anchor="middle">${a}</text>`;
        }
        return marcas;
      })()}
    </svg>`;
}

let periodoGraficos = "mensal";
let itemIsolado = null;
const tiposExcluidos = new Set();
function agregarPeriodo(retratos) {
  if (periodoGraficos === "mensal") return retratos;
  const porAno = new Map();
  for (const r of retratos) porAno.set(r.data.slice(0, 4), r);
  return [...porAno.values()];
}
function desenharGraficos(retratosTodos) {
  $("#btn-filtros").textContent = tiposExcluidos.size
    ? `Filtros (${tiposExcluidos.size} excluído${tiposExcluidos.size > 1 ? "s" : ""})` : "Filtros";
  const retratos = agregarPeriodo(retratosTodos);
  const caixaVar = $("#grafico-variacao");
  if (retratos.length < 2) {
    caixaVar.innerHTML = `<p class="nota">Guarda pelo menos dois retratos ${periodoGraficos === "anual" ? "em anos diferentes" : ""} para veres a variação entre eles.</p>`;
  } else {
    const liquidoAjustado = (r) => tiposExcluidos.size && Array.isArray(r.itens)
      ? r.liquido - r.itens.filter((it) => tiposExcluidos.has(it.tipo))
          .reduce((s, it) => s + (TIPOS[it.tipo]?.lado === "passivo" ? -(it.valorEUR || 0) : (it.valorEUR || 0)), 0)
      : r.liquido;
    const difs = retratos.slice(1).map((r, i) => ({ data: r.data, dif: liquidoAjustado(r) - liquidoAjustado(retratos[i]) }));
    const maxAbs = Math.max(...difs.map((d) => Math.abs(d.dif)), 1);
    const W = 560, H = 200, M = 14, base = H / 2;
    const bw = Math.min(64, (W - 2 * M) / difs.length * 0.6);
    const passo = (W - 2 * M) / difs.length;
    caixaVar.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Variação entre retratos">
      <line x1="${M}" y1="${base}" x2="${W - M}" y2="${base}" stroke="#2a2f3a"></line>
      ${difs.map((d, i) => {
        const alt = Math.abs(d.dif) / maxAbs * (base - 34);
        const x = M + passo * i + (passo - bw) / 2;
        const y = d.dif >= 0 ? base - alt : base;
        const cor = d.dif >= 0 ? "#7bc47f" : "#e07a6a";
        const abs = Math.abs(d.dif);
        const curto = abs >= 1000 ? (abs / 1000).toFixed(abs >= 10000 ? 0 : 1).replace(".", ",") + "k"
          : String(Math.round(abs));
        const rotulo = meta.ocultar ? "••••" : (d.dif >= 0 ? "+" : "−") + curto + " €";
        const meses = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
        const rotuloData = periodoGraficos === "anual" ? d.data.slice(0, 4)
          : meses[Number(d.data.slice(5, 7)) - 1] + "/" + d.data.slice(2, 4);
        return `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(alt, 2)}" rx="4" fill="${cor}"></rect>
          <text x="${x + bw / 2}" y="${d.dif >= 0 ? y - 6 : y + alt + 16}" text-anchor="middle" font-size="13" font-weight="600" fill="${cor}">${escapar(rotulo)}</text>
          <text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle" font-size="12">${escapar(rotuloData)}</text>`;
      }).join("")}
    </svg>`;
  }

  const caixaItens = $("#grafico-itens");
  const comDetalhe = retratos.filter((r) => Array.isArray(r.itens) && r.itens.length);
  const series = new Map();
  for (const r of comDetalhe) for (const it of r.itens) {
    if (tiposExcluidos.has(it.tipo)) continue;
    if (it.valorEUR === null || it.valorEUR === undefined) continue;
    if (!series.has(it.id)) series.set(it.id, { nome: it.nome, pontos: [] });
    series.get(it.id).pontos.push({ data: r.data, valor: it.valorEUR });
  }
  const linhas = [...series.values()].filter((s) => s.pontos.length >= 2);
  if (!linhas.length) {
    caixaItens.innerHTML = '<p class="nota">Guarda retratos em meses diferentes para veres a evolução de cada item. Retratos antigos, só com totais, não entram aqui.</p>';
    return;
  }
  const cores = ["#d8b36a", "#7bc47f", "#6aa8e0", "#e07a6a", "#b48ce0", "#5fc4b5", "#e0c46a", "#e08ab8"];
  const datas = comDetalhe.map((r) => r.data);
  const valores = linhas.flatMap((s) => s.pontos.map((p) => p.valor));
  let min = Math.min(...valores, 0), max = Math.max(...valores, 0);
  if (min === max) { min -= 1; max += 1; }
  const W = 560, H = 210, M = 14;
  const t0 = new Date(datas[0] + "T00:00:00").getTime();
  const t1 = new Date(datas[datas.length - 1] + "T00:00:00").getTime();
  const x = (data) => M + ((new Date(data + "T00:00:00").getTime() - t0) / Math.max(t1 - t0, 1)) * (W - 2 * M);
  const y = (v) => H - 26 - ((v - min) / (max - min)) * (H - 52);
  const passoBruto = (max - min) / 4;
  const magnitude = Math.pow(10, Math.floor(Math.log10(passoBruto)));
  const passo = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((p) => p >= passoBruto) || magnitude * 10;
  let referencias = "";
  for (let v = Math.ceil(min / passo) * passo; v <= max; v += passo) {
    referencias += `<line x1="${M}" y1="${y(v)}" x2="${W - M}" y2="${y(v)}" stroke="#3a4152" stroke-dasharray="5 4"></line>
      <text x="${M}" y="${y(v) - 4}">${meta.ocultar ? "••••" : escapar(eur.format(v))}</text>`;
  }
  const ano0 = new Date(t0).getFullYear(), ano1 = new Date(t1).getFullYear();
  const passoAnos = ano1 - ano0 <= 3 ? 1 : ano1 - ano0 <= 8 ? 2 : 5;
  let marcas = "";
  for (let a = ano0; a <= ano1; a += passoAnos) {
    const tx = M + ((new Date(a, 0, 1).getTime() - t0) / Math.max(t1 - t0, 1)) * (W - 2 * M);
    if (tx < M || tx > W - M) continue;
    marcas += `<line x1="${tx}" y1="${H - 26}" x2="${tx}" y2="14" stroke="#232833"></line>
      <text x="${tx}" y="${H - 6}" text-anchor="middle">${a}</text>`;
  }
  caixaItens.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Evolução por item">
    ${referencias}${marcas}
    ${linhas.map((s, i) => {
      if (itemIsolado && s.nome !== itemIsolado) return "";
      const cor = cores[i % cores.length];
      const pontos = s.pontos.map((p) => `${x(p.data).toFixed(1)},${y(p.valor).toFixed(1)}`).join(" ");
      return `<polyline points="${pontos}" fill="none" stroke="${cor}" stroke-width="2.5" stroke-linejoin="round"></polyline>
        ${s.pontos.map((p) => `<circle cx="${x(p.data)}" cy="${y(p.valor)}" r="3.5" fill="${cor}"></circle>`).join("")}`;
    }).join("")}
  </svg>
  <div class="legenda">${linhas.map((s, i) =>
    `<button type="button" class="legenda-item${itemIsolado && s.nome !== itemIsolado ? " esbatida" : ""}" data-isolar="${escapar(s.nome)}"><i style="background:${cores[i % cores.length]}"></i>${escapar(s.nome)}</button>`).join("")}</div>`;
  caixaItens.querySelectorAll("[data-isolar]").forEach((b) => {
    b.addEventListener("click", () => {
      itemIsolado = itemIsolado === b.dataset.isolar ? null : b.dataset.isolar;
      desenhar();
    });
  });
}

/* ---------- FIRE ---------- */
const FIRE_PADRAO = { despesa: 24000, anos: 40, excluirImovel: true, poupanca: 500,
  crescimento: 2, inflacao: 2, idade: 40, rentMedia: 7, rentPess: 4, rentOtim: 10 };
const FIRE_CAMPOS = [["despesa", "#fire-despesa"], ["anos", "#fire-anos"],
  ["poupanca", "#fire-poupanca"], ["crescimento", "#fire-crescimento"],
  ["rentMedia", "#fire-rent-media"],
  ["rentPess", "#fire-rent-pess"], ["rentOtim", "#fire-rent-otim"], ["inflacao", "#fire-inflacao"]];
function fireConfig() { return { ...FIRE_PADRAO, ...(estado.fire || {}) }; }
function idadeAtual(cfg) {
  if (!cfg.nascimento) return cfg.idade;
  const nasc = new Date(cfg.nascimento + "T00:00:00");
  const hoje = new Date();
  let idade = hoje.getFullYear() - nasc.getFullYear();
  const aniversario = new Date(hoje.getFullYear(), nasc.getMonth(), nasc.getDate());
  if (hoje < aniversario) idade--;
  return idade;
}
function metaFire(cfg, mes) {
  const rm = Math.pow(1 + cfg.rentMedia / 100, 1 / 12) - 1;
  const im = Math.pow(1 + cfg.inflacao / 100, 1 / 12) - 1;
  const despesaMes = (cfg.despesa / 12) * Math.pow(1 + im, mes);
  const n = Math.max(cfg.anos, 0) * 12;
  if (n === 0 || cfg.despesa <= 0) return 0;
  if (Math.abs(rm - im) < 1e-9) return despesaMes * n;
  return despesaMes * (1 - Math.pow((1 + im) / (1 + rm), n)) / (rm - im);
}
function simularFire(inicial, cfg, rentAnual) {
  const pontos = [{ ano: 0, valor: inicial }];
  let valor = inicial, poup = cfg.poupanca;
  let mesesMeta = inicial >= metaFire(cfg, 0) && metaFire(cfg, 0) > 0 ? 0 : null;
  let mesesFim = null;
  const rentMes = Math.pow(1 + rentAnual / 100, 1 / 12) - 1;
  const infMes = Math.pow(1 + cfg.inflacao / 100, 1 / 12) - 1;
  for (let mes = 1; mes <= 80 * 12; mes++) {
    if (mesesMeta === null) {
      valor = valor * (1 + rentMes) + poup;
      if (metaFire(cfg, mes) > 0 && valor >= metaFire(cfg, mes)) mesesMeta = mes;
    } else {
      const levantamento = (cfg.despesa / 12) * Math.pow(1 + infMes, mes);
      valor = valor * (1 + rentMes) - levantamento;
      if (valor <= 0) { valor = 0; mesesFim = mes; }
    }
    if (mes % 12 === 0 || mesesFim === mes) {
      pontos.push({ ano: mes / 12, valor });
      if (mesesMeta === null) poup *= 1 + cfg.crescimento / 100;
    }
    if (mesesFim !== null) break;
  }
  return { pontos, mesesMeta, mesesFim };
}
function desenharFire(t) {
  const cfg = fireConfig();
  for (const [campo, sel] of FIRE_CAMPOS)
    if (document.activeElement !== $(sel)) $(sel).value = String(cfg[campo]).replace(".", ",");
  $("#fire-excluir-imovel").checked = cfg.excluirImovel;
  if (document.activeElement !== $("#fire-nascimento"))
    $("#fire-nascimento").value = cfg.nascimento || "";
  const metaAtual = metaFire(cfg, 0);
  const imovel = itensAtivos().filter((i) => i.tipo === "imovel")
    .reduce((s, i) => s + (emEUR(i) ?? 0), 0);
  const inicial = t.liquido - (cfg.excluirImovel ? imovel : 0);
  $("#fire-meta").innerHTML = metaAtual > 0
    ? `Partida: ${fmtEUR(inicial)}`
    : "Preenche a despesa anual e os anos de duração.";
  const cenarios = [
    { nome: "Otimista", rent: cfg.rentOtim, cor: "#7bc47f" },
    { nome: "Média", rent: cfg.rentMedia, cor: "#d8b36a" },
    { nome: "Pessimista", rent: cfg.rentPess, cor: "#e07a6a" }
  ].map((c) => ({ ...c, ...simularFire(inicial, cfg, c.rent) }));
  const anoAtual = new Date().getFullYear();
  $("#fire-resultados").innerHTML = cenarios.map((c) => {
    if (c.mesesMeta === null)
      return `<div class="fire-linha"><div class="fire-topo"><b style="color:${c.cor}">${c.nome} (${String(c.rent).replace(".", ",")}%)</b><strong>mais de 60 anos</strong></div></div>`;
    const anos = c.mesesMeta / 12;
    const ano = anoAtual + Math.floor(anos);
    const idade = Math.round(idadeAtual(cfg) + anos);
    const fim = c.mesesFim === null
      ? "o dinheiro não acaba"
      : `dinheiro até ${anoAtual + Math.floor(c.mesesFim / 12)} (${Math.round(idadeAtual(cfg) + c.mesesFim / 12)} anos)`;
    return `<div class="fire-linha">
      <div class="fire-topo"><b style="color:${c.cor}">${c.nome} (${String(c.rent).replace(".", ",")}%)</b>
      <strong>${c.mesesMeta === 0 ? "já lá estás 🎉" : ano + " (" + idade + " anos)"}</strong></div>
      <div class="fire-baixo"><small>${anos < 1 ? "menos de 1 ano" : "em " + anos.toFixed(1).replace(".", ",") + " anos"}</small><small>${fim}</small></div></div>`;
  }).join("");
  const media = cenarios.find((c) => c.nome === "Média");
  const metaGrafico = metaFire(cfg, media.mesesMeta ?? 0);
  const maxAno = Math.max(media.pontos[media.pontos.length - 1].ano, 5);
  const maxValor = Math.max(metaGrafico, ...media.pontos.map((p) => p.valor)) * 1.05;
  const W = 560, H = 230, M = 14;
  const x = (ano) => M + (ano / maxAno) * (W - 2 * M);
  const y = (v) => H - 26 - (Math.max(v, 0) / maxValor) * (H - 52);
  $("#fire-grafico").innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Projeção FIRE">
    <polyline points="${Array.from({ length: Math.floor(maxAno) + 1 }, (_, a) => `${x(a).toFixed(1)},${y(metaFire(cfg, a * 12)).toFixed(1)}`).join(" ")}"
      fill="none" stroke="#9aa3b2" stroke-width="1.5" stroke-dasharray="5 4"></polyline>
    ${cenarios.filter((c) => c.mesesMeta !== null).map((c) => {
      const valorMeta = metaFire(cfg, c.mesesMeta);
      return `<line x1="${M}" y1="${y(valorMeta)}" x2="${W - M}" y2="${y(valorMeta)}" stroke="${c.cor}" stroke-opacity="0.45" stroke-dasharray="5 4"></line>
      <text x="${W - M}" y="${y(valorMeta) - 6}" text-anchor="end" fill="${c.cor}">meta ${c.nome.toLowerCase()} ${meta.ocultar ? "••••" : escapar(eur.format(valorMeta))}</text>`;
    }).join("")}
    ${cenarios.map((c) => `<polyline points="${c.pontos.map((p) => `${x(p.ano).toFixed(1)},${y(p.valor).toFixed(1)}`).join(" ")}"
      fill="none" stroke="${c.cor}" stroke-width="2.5" stroke-linejoin="round"></polyline>
      ${c.mesesMeta !== null && c.mesesMeta > 0 ? `<circle cx="${x(c.mesesMeta / 12)}" cy="${y(metaFire(cfg, c.mesesMeta))}" r="4.5" fill="${c.cor}"></circle>` : ""}`).join("")}
    ${(() => {
      const passo = maxAno <= 15 ? 2 : maxAno <= 35 ? 5 : 10;
      let marcas = "";
      for (let a = 0; a <= maxAno; a += passo) {
        marcas += `<line x1="${x(a)}" y1="${H - 26}" x2="${x(a)}" y2="14" stroke="#2a2f3a" stroke-width="1"></line>
          <text x="${x(a)}" y="${H - 6}" text-anchor="middle">${anoAtual + a}</text>`;
      }
      return marcas;
    })()}
  </svg>
  <div class="legenda">${cenarios.map((c) => `<span><i style="background:${c.cor}"></i>${c.nome}</span>`).join("")}</div>`;
}

let retratoAberto = null;
function desenharRetratos(retratos) {
  const seccao = $("#seccao-retratos");
  seccao.hidden = retratos.length === 0;
  if (seccao.hidden) return;
  $("#lista-retratos").innerHTML = [...retratos].reverse().map((r, idx, arr) => {
    const anterior = arr[idx + 1];
    let difHtml = "";
    if (anterior) {
      const dif = Math.round((r.liquido - anterior.liquido) * 100) / 100;
      if (Math.abs(dif) >= 0.05) {
        const abs = Math.abs(dif);
        const curto = abs >= 1000 ? (abs / 1000).toFixed(abs >= 10000 ? 0 : 1).replace(".", ",") + "k"
          : String(Math.round(abs));
        difHtml = `<small class="${dif > 0 ? "sobe" : "desce"}">${meta.ocultar ? "••••" : (dif > 0 ? "+" : "−") + curto + " €"}</small>`;
      }
    }
    return `<button type="button" class="retrato retrato-clicavel" data-abrir-retrato="${r.id}">
     <div><b>${escapar(r.data)}</b>${r.rotulo ? ` <small class="rotulo-inline">${escapar(r.rotulo)}</small>` : ""}
     <small>Ativos ${fmtEUR(r.ativos)} · Dívidas ${fmtEUR(r.dividas)}</small></div>
     <div class="retrato-valor"><strong>${fmtEUR(r.liquido)}</strong>${difHtml}</div></button>`;
  }).join("");
  document.querySelectorAll("[data-abrir-retrato]").forEach((b) => {
    b.addEventListener("click", () => abrirRetrato(b.dataset.abrirRetrato));
  });
}
function abrirRetrato(id) {
  const r = estado.retratos.find((x) => x.id === id);
  if (!r) return;
  retratoAberto = r;
  $("#dlg-retrato-titulo").textContent = "Retrato de " + r.data + (r.rotulo ? " · " + r.rotulo : "");
  $("#dlg-retrato-resumo").textContent =
    `Líquido ${fmtEUR(r.liquido)} · Ativos ${fmtEUR(r.ativos)} · Dívidas ${fmtEUR(r.dividas)}`;
  $("#dlg-retrato-itens").innerHTML = (r.itens && r.itens.length)
    ? [...r.itens].sort((a, b) => (b.valorEUR ?? 0) - (a.valorEUR ?? 0)).map((it) =>
      `<div class="retrato"><div><b>${escapar(it.nome)}</b>
       <small>${escapar(TIPOS[it.tipo]?.nome || it.tipo)}${it.conjunto ? " · conjunto" : ""}</small></div>
       <div><strong>${it.valorEUR === null || it.valorEUR === undefined ? "—" : fmtEUR(it.valorEUR)}</strong></div></div>`).join("")
    : '<p class="nota">Este retrato não tem detalhe de itens guardado.</p>';
  $("#dlg-retrato").showModal();
}

/* ---------- itens ---------- */
function abrirItem(id) {
  itemEmEdicao = id ? estado.itens.find((i) => i.id === id) : null;
  $("#dlg-item-titulo").textContent = itemEmEdicao ? "Editar item" : "Novo item";
  $("#f-nome").value = itemEmEdicao?.nome || "";
  $("#f-tipo").value = itemEmEdicao?.tipo || "conta";
  $("#f-saldo").value = itemEmEdicao ? String(itemEmEdicao.saldo).replace(".", ",") : "";
  $("#f-moeda").value = itemEmEdicao?.moeda || "EUR";
  $("#f-conjunto").checked = !!itemEmEdicao?.conjunto;
  $("#f-instituicao").value = itemEmEdicao?.instituicao || "";
  $("#f-notas").value = itemEmEdicao?.notas || "";
  $("#btn-apagar-item").hidden = !itemEmEdicao;
  $("#dlg-item").showModal();
}
async function guardarItem(ev) {
  ev.preventDefault();
  const saldo = parseNumero($("#f-saldo").value);
  if (!Number.isFinite(saldo)) { mensagem("Saldo inválido."); return; }
  const dados = {
    nome: $("#f-nome").value.trim(),
    tipo: $("#f-tipo").value,
    saldo, moeda: $("#f-moeda").value,
    conjunto: $("#f-conjunto").checked,
    instituicao: $("#f-instituicao").value.trim(),
    notas: $("#f-notas").value.trim(),
    atualizadoEm: Date.now(), apagado: false
  };
  if (itemEmEdicao) Object.assign(itemEmEdicao, dados);
  else estado.itens.push({ id: uid(), criadoEm: Date.now(), ...dados });
  await guardar();
  $("#dlg-item").close(); desenhar(); mensagem("Item guardado.");
}

/* ---------- atualizar saldos ---------- */
function abrirAtualizar() {
  const itens = itensAtivos().slice().sort((a, b) => a.nome.localeCompare(b.nome, "pt"));
  if (!itens.length) { mensagem("Ainda não há itens."); return; }
  $("#atualizar-lista").innerHTML = itens.map((it) =>
    `<div class="atualizar-linha"><div>${escapar(it.nome)}
     <small>${TIPOS[it.tipo].nome} · ${it.moeda}${it.conjunto ? " · conjunto" : ""}</small></div>
     <input data-saldo="${it.id}" inputmode="decimal" value="${String(it.saldo).replace(".", ",")}"></div>`
  ).join("");
  $("#dlg-atualizar").showModal();
}
async function guardarSaldos(ev) {
  ev.preventDefault();
  let alterados = 0;
  document.querySelectorAll("[data-saldo]").forEach((input) => {
    const it = estado.itens.find((i) => i.id === input.dataset.saldo);
    const v = parseNumero(input.value);
    if (it && Number.isFinite(v) && v !== it.saldo) {
      it.saldo = v; it.atualizadoEm = Date.now(); alterados++;
    }
  });
  await guardar();
  $("#dlg-atualizar").close(); desenhar();
  mensagem(alterados ? alterados + " saldo(s) atualizado(s)." : "Sem alterações.");
}

/* ---------- retratos ---------- */
async function guardarRetrato() {
  if (!itensAtivos().length) { mensagem("Adiciona itens antes de guardar um retrato."); return; }
  const t = totais();
  const rotulo = prompt("Rótulo do retrato (opcional):", "");
  if (rotulo === null) return;
  estado.retratos.push({
    id: uid(), data: hojeISO(), rotulo: rotulo.trim(),
    ativos: Math.round(t.ativos * 100) / 100,
    dividas: Math.round(t.dividas * 100) / 100,
    liquido: Math.round(t.liquido * 100) / 100,
    taxasData,
    itens: itensAtivos().map((it) => ({
      id: it.id, nome: it.nome, tipo: it.tipo, moeda: it.moeda,
      saldo: it.saldo, conjunto: !!it.conjunto,
      valorEUR: emEUR(it) === null ? null : Math.round(emEUR(it) * 100) / 100
    })),
    criadoEm: Date.now(), atualizadoEm: Date.now(), apagado: false
  });
  await guardar(); desenhar(); mensagem("Retrato guardado.");
}

/* ---------- exportar / importar ---------- */
function descarregar(nome, conteudo, tipo) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  a.download = nome; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function exportarJSON() {
  descarregar("patrimonio-liquido-" + hojeISO() + ".json",
    JSON.stringify({ itens: itensAtivos(), retratos: retratosAtivos(), fire: estado.fire }, null, 2),
    "application/json");
}
function celulaCSV(v) {
  const s = String(v ?? "");
  return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function exportarCSV() {
  const linhas = [["data", "nome", "tipo", "saldo", "moeda", "conjunto"]];
  const hoje = hojeISO();
  for (const r of retratosAtivos()) {
    if (r.data === hoje) continue;
    for (const it of r.itens || []) {
      linhas.push([r.data, it.nome, it.tipo, String(it.saldo).replace(".", ","),
        it.moeda, it.conjunto ? "sim" : "nao"]);
    }
  }
  for (const it of itensAtivos()) {
    linhas.push([hoje, it.nome, it.tipo, String(it.saldo).replace(".", ","),
      it.moeda, it.conjunto ? "sim" : "nao"]);
  }
  descarregar("patrimonio-liquido-" + hoje + ".csv",
    linhas.map((l) => l.map(celulaCSV).join(";")).join("\n"), "text/csv;charset=utf-8");
}
function analisarCSV(texto) {
  const linhas = texto.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!linhas.length) return [];
  const sep = linhas[0].includes(";") ? ";" : ",";
  const partir = (linha) => {
    const out = []; let atual = "", aspas = false;
    for (let i = 0; i < linha.length; i++) {
      const c = linha[i];
      if (aspas) {
        if (c === '"' && linha[i + 1] === '"') { atual += '"'; i++; }
        else if (c === '"') aspas = false;
        else atual += c;
      } else if (c === '"') aspas = true;
      else if (c === sep) { out.push(atual); atual = ""; }
      else atual += c;
    }
    out.push(atual); return out.map((s) => s.trim());
  };
  const cab = partir(linhas[0]).map((s) => s.toLowerCase());
  const idx = (nomes) => cab.findIndex((c) => nomes.includes(c));
  const iNome = idx(["nome", "name"]), iTipo = idx(["tipo", "type"]),
        iSaldo = idx(["saldo", "balance", "valor", "amount"]),
        iMoeda = idx(["moeda", "currency"]),
        iConj = idx(["conjunto", "joint"]),
        iInst = idx(["instituicao", "instituição", "institution"]),
        iNotas = idx(["notas", "notes"]);
  if (iNome < 0 || iSaldo < 0) return null;
  const tipoPorNome = {};
  for (const [chave, t] of Object.entries(TIPOS)) {
    tipoPorNome[chave] = chave; tipoPorNome[t.nome.toLowerCase()] = chave;
  }
  return linhas.slice(1).map((linha) => {
    const c = partir(linha);
    const tipoBruto = iTipo >= 0 ? c[iTipo].toLowerCase() : "conta";
    return {
      nome: c[iNome],
      tipo: tipoPorNome[tipoBruto] || "outro-ativo",
      saldo: parseNumero(c[iSaldo]),
      moeda: (iMoeda >= 0 && MOEDAS.includes(c[iMoeda].toUpperCase())) ? c[iMoeda].toUpperCase() : "EUR",
      conjunto: iConj >= 0 && ["sim", "s", "true", "1", "yes"].includes(c[iConj].toLowerCase()),
      instituicao: iInst >= 0 ? c[iInst] : "",
      notas: iNotas >= 0 ? c[iNotas] : ""
    };
  }).filter((r) => r.nome && Number.isFinite(r.saldo));
}

function analisarCSVHistorico(texto) {
  const linhas = texto.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (linhas.length < 2) return null;
  const sep = linhas[0].includes(";") ? ";" : ",";
  const cab = linhas[0].split(sep).map((s) => s.trim().toLowerCase());
  const idx = (nomes) => cab.findIndex((c) => nomes.includes(c));
  const iData = idx(["data", "date"]), iNome = idx(["nome", "name"]),
        iTipo = idx(["tipo", "type"]), iSaldo = idx(["saldo", "balance", "valor", "amount"]),
        iMoeda = idx(["moeda", "currency"]), iConj = idx(["conjunto", "joint"]);
  if (iData < 0 || iNome < 0 || iSaldo < 0) return null;
  const tipoPorNome = {};
  for (const [chave, t] of Object.entries(TIPOS)) {
    tipoPorNome[chave] = chave; tipoPorNome[t.nome.toLowerCase()] = chave;
  }
  const porData = new Map();
  for (const linha of linhas.slice(1)) {
    const c = linha.split(sep).map((s) => s.trim());
    const data = c[iData], nome = c[iNome], saldo = parseNumero(c[iSaldo]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data || "") || !nome || !Number.isFinite(saldo)) continue;
    const tipo = tipoPorNome[(iTipo >= 0 ? c[iTipo] : "conta").toLowerCase()] || "outro-ativo";
    const moeda = (iMoeda >= 0 && MOEDAS.includes(c[iMoeda].toUpperCase())) ? c[iMoeda].toUpperCase() : "EUR";
    const conjunto = iConj >= 0 && ["sim", "s", "true", "1", "yes"].includes(c[iConj].toLowerCase());
    if (!porData.has(data)) porData.set(data, []);
    porData.get(data).push({ nome, tipo, saldo, moeda, conjunto });
  }
  return [...porData.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([data, itens]) => ({ data, itens }));
}
async function importarHistoricoCSV(texto) {
  const grupos = analisarCSVHistorico(texto);
  if (!grupos || !grupos.length) return false;
  const retratos = grupos.map(({ data, itens }) => {
    let ativos = 0, dividas = 0;
    const detalhe = itens.map((r) => {
      const existente = itensAtivos().find((x) => x.nome.toLowerCase() === r.nome.toLowerCase());
      const taxa = taxas[r.moeda];
      let valorEUR = taxa ? r.saldo / taxa : null;
      if (valorEUR !== null && r.conjunto) valorEUR /= 2;
      if (valorEUR !== null) {
        if (TIPOS[r.tipo]?.lado === "passivo") dividas += valorEUR; else ativos += valorEUR;
      }
      return { id: existente?.id || ("hist-" + r.nome.toLowerCase().replace(/[^a-z0-9]+/g, "-")),
        nome: r.nome, tipo: r.tipo, moeda: r.moeda, saldo: r.saldo,
        conjunto: r.conjunto,
        valorEUR: valorEUR === null ? null : Math.round(valorEUR * 100) / 100 };
    });
    return { id: uid(), data, rotulo: "Importado",
      ativos: Math.round(ativos * 100) / 100,
      dividas: Math.round(dividas * 100) / 100,
      liquido: Math.round((ativos - dividas) * 100) / 100,
      taxasData, itens: detalhe,
      criadoEm: Date.now(), atualizadoEm: Date.now(), apagado: false };
  });
  const resumo = retratos.map((r) => `${r.data}: ${fmtEUR(r.liquido)} (${r.itens.length} itens)`).join("\n");
  if (!confirm(`Importar ${retratos.length} retrato(s) histórico(s)?\n\n${resumo}\n\nRetratos existentes nestas datas são substituídos. Os saldos atuais não são alterados.`))
    return true;
  const datas = new Set(retratos.map((r) => r.data));
  estado.retratos = estado.retratos.filter((r) => r.apagado || !datas.has(r.data));
  estado.retratos.push(...retratos);
  await guardar(); desenhar();
  mensagem(`Histórico importado: ${retratos.length} retrato(s).`);
  return true;
}

async function importarCSV(ficheiro) {
  const texto = await ficheiro.text();
  if (await importarHistoricoCSV(texto)) return;
  const registos = analisarCSV(texto);
  if (registos === null) { mensagem("CSV sem colunas nome/saldo reconhecíveis."); return; }
  if (!registos.length) { mensagem("CSV sem linhas válidas."); return; }
  importacaoPendente = registos;
  $("#importar-lista").innerHTML = registos.map((r, i) => {
    const existente = itensAtivos().find((x) => x.nome.toLowerCase() === r.nome.toLowerCase());
    return `<label class="importar-linha"><input type="checkbox" data-importar="${i}" checked>
      <span><b>${escapar(r.nome)}</b> — ${TIPOS[r.tipo].nome}${r.conjunto ? " · conjunto" : ""}
      <small>${existente
        ? `atualiza: ${fmtMoeda(existente.saldo, existente.moeda)} → ${fmtMoeda(r.saldo, r.moeda)}`
        : `novo: ${fmtMoeda(r.saldo, r.moeda)}`}</small></span></label>`;
  }).join("");
  $("#dlg-importar").showModal();
}
async function confirmarImportacao(ev) {
  ev.preventDefault();
  let criados = 0, atualizados = 0;
  document.querySelectorAll("[data-importar]:checked").forEach((caixa) => {
    const r = importacaoPendente[Number(caixa.dataset.importar)];
    const existente = itensAtivos().find((x) => x.nome.toLowerCase() === r.nome.toLowerCase());
    if (existente) {
      Object.assign(existente, r, { atualizadoEm: Date.now() }); atualizados++;
    } else {
      estado.itens.push({ id: uid(), criadoEm: Date.now(), atualizadoEm: Date.now(), apagado: false, ...r });
      criados++;
    }
  });
  await guardar();
  $("#dlg-importar").close(); desenhar();
  mensagem(`Importado: ${criados} novo(s), ${atualizados} atualizado(s).`);
}
async function importarJSON(ficheiro) {
  try {
    const dados = JSON.parse(await ficheiro.text());
    if (!Array.isArray(dados.itens)) throw new Error("formato");
    if (!confirm("Substituir os dados atuais pelos do ficheiro JSON?")) return;
    estado = { itens: dados.itens, retratos: Array.isArray(dados.retratos) ? dados.retratos : [], fire: dados.fire || null };
    await guardar(); desenhar(); mensagem("JSON importado.");
  } catch { mensagem("Ficheiro JSON inválido."); }
}

/* ---------- Google Drive (appDataFolder) ---------- */
let tokenGoogle = null;
function clientIdGoogle() {
  return localStorage.getItem("pl-client-id") || window.APP_CONFIG.googleClientId || "";
}
function obterToken() {
  return new Promise((res, rej) => {
    const guardado = sessionStorage.getItem("pl-token");
    if (guardado) {
      const { token, expira } = JSON.parse(guardado);
      if (Date.now() < expira) { tokenGoogle = token; res(token); return; }
    }
    if (!clientIdGoogle()) { rej(new Error("Falta o Client ID OAuth: cola-o em Configurações → Google Drive.")); return; }
    if (!window.google?.accounts?.oauth2) { rej(new Error("Biblioteca Google ainda a carregar.")); return; }
    const cliente = google.accounts.oauth2.initTokenClient({
      client_id: clientIdGoogle(),
      scope: "https://www.googleapis.com/auth/drive.appdata",
      callback: (resp) => {
        if (resp.error) { rej(new Error(resp.error)); return; }
        tokenGoogle = resp.access_token;
        sessionStorage.setItem("pl-token", JSON.stringify({
          token: tokenGoogle, expira: Date.now() + (Number(resp.expires_in || 3600) - 60) * 1000
        }));
        res(tokenGoogle);
      },
      error_callback: (e) => rej(new Error(e?.type || "autenticação cancelada"))
    });
    cliente.requestAccessToken({ prompt: "" });
  });
}
async function driveFetch(url, opcoes = {}) {
  const resp = await fetch(url, {
    ...opcoes,
    headers: { Authorization: "Bearer " + tokenGoogle, ...(opcoes.headers || {}) }
  });
  if (resp.status === 401) sessionStorage.removeItem("pl-token");
  if (!resp.ok) throw new Error("Drive respondeu " + resp.status);
  return resp;
}

function contarDiferencas(local, remoto) {
  let up = 0, down = 0;
  for (const chave of ["itens", "retratos"]) {
    const remotoPorId = new Map((remoto?.[chave] || []).map((x) => [x.id, x]));
    const localPorId = new Map((local[chave] || []).map((x) => [x.id, x]));
    for (const x of local[chave] || []) {
      const o = remotoPorId.get(x.id);
      if (!o || (x.atualizadoEm || 0) > (o.atualizadoEm || 0)) up += 1;
    }
    for (const x of remoto?.[chave] || []) {
      const o = localPorId.get(x.id);
      if (!o || (x.atualizadoEm || 0) > (o.atualizadoEm || 0)) down += 1;
    }
  }
  if (local.fire && (!remoto?.fire || (local.fire.atualizadoEm || 0) > (remoto.fire.atualizadoEm || 0))) up += 1;
  if (remoto?.fire && (!local.fire || (remoto.fire.atualizadoEm || 0) > (local.fire.atualizadoEm || 0))) down += 1;
  return { up, down };
}
function pendentesLocais() {
  if (ultimoRemoto) return contarDiferencas(estado, ultimoRemoto).up;
  const desde = meta.ultimoSync ? new Date(meta.ultimoSync).getTime() : 0;
  return [...estado.itens, ...estado.retratos]
    .filter((x) => (x.atualizadoEm || 0) > desde).length
    + ((estado.fire?.atualizadoEm || 0) > desde ? 1 : 0);
}
async function verificarUpdatesCloud() {
  // Só sinaliza (badges ↑/↓); nunca sincroniza nem pede login.
  // Sem Client ID configurado, nem tenta. Se falhar, não sinaliza nada.
  try {
    if (!clientIdGoogle()) return;
    for (let i = 0; i < 50 && !window.google?.accounts?.oauth2; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    await obterToken();
    const nome = window.APP_CONFIG.driveFileName;
    let fileId = meta.driveFileId;
    if (!fileId) {
      const q = encodeURIComponent(`name='${nome}'`);
      const lista = await (await driveFetch(
        `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,name)`)).json();
      fileId = lista.files?.[0]?.id || null;
    }
    if (!fileId) {
      ultimoRemoto = { itens: [], retratos: [], fire: null };
      cloudPending = 0;
      desenhar();
      return;
    }
    const remoto = await (await driveFetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`)).json();
    ultimoRemoto = remoto;
    cloudPending = contarDiferencas(estado, remoto).down;
    desenhar();
  } catch (e) { /* sem rede/sessão: não sinalizar nada */ }
}
function fundir(local, remoto) {
  const fundirLista = (a, b) => {
    const mapa = new Map();
    for (const x of [...(a || []), ...(b || [])]) {
      const atual = mapa.get(x.id);
      if (!atual || (x.atualizadoEm || 0) > (atual.atualizadoEm || 0)) mapa.set(x.id, x);
    }
    return [...mapa.values()];
  };
  const fire = (remoto?.fire?.atualizadoEm || 0) > (local.fire?.atualizadoEm || 0) ? remoto.fire : local.fire;
  return { itens: fundirLista(local.itens, remoto?.itens),
           retratos: fundirLista(local.retratos, remoto?.retratos), fire };
}
async function sincronizar() {
  if (!clientIdGoogle()) {
    mensagem("Sincronização ainda não configurada (falta o Client ID).");
    return;
  }
  const btn = $("#btn-sync");
  aSincronizar = true;
  btn.disabled = true; btn.classList.add("a-girar");
  try {
    await obterToken();
    const nome = window.APP_CONFIG.driveFileName;
    let fileId = meta.driveFileId;
    if (!fileId) {
      const q = encodeURIComponent(`name='${nome}'`);
      const lista = await (await driveFetch(
        `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,name)`)).json();
      fileId = lista.files?.[0]?.id || null;
    }
    let remoto = null;
    if (fileId) {
      remoto = await (await driveFetch(
        `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`)).json();
    }
    estado = fundir(estado, remoto);
    const corpo = JSON.stringify(estado);
    if (fileId) {
      await driveFetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`,
        { method: "PATCH", headers: { "Content-Type": "application/json" }, body: corpo });
    } else {
      const fronteira = "pl" + uid();
      const multipart =
        `--${fronteira}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        JSON.stringify({ name: nome, parents: ["appDataFolder"] }) +
        `\r\n--${fronteira}\r\nContent-Type: application/json\r\n\r\n${corpo}\r\n--${fronteira}--`;
      const criado = await (await driveFetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
        { method: "POST",
          headers: { "Content-Type": `multipart/related; boundary=${fronteira}` },
          body: multipart })).json();
      fileId = criado.id;
    }
    meta.driveFileId = fileId;
    meta.ultimoSync = new Date().toISOString();
    ultimoRemoto = JSON.parse(JSON.stringify(estado)); cloudPending = 0;
    await guardar(); desenhar();
    mensagem("Sincronizado com o Google Drive.");
  } catch (e) {
    mensagem("Sincronização falhou: " + e.message);
  } finally {
    aSincronizar = false;
    btn.disabled = !clientIdGoogle(); btn.classList.remove("a-girar");
  }
}

async function reverterDoDrive() {
  if (!clientIdGoogle()) {
    mensagem("Sincronização ainda não configurada (falta o Client ID).");
    return;
  }
  if (!confirm("Descartar todas as alterações locais por sincronizar e substituir os dados deste aparelho pelos que estão no Google Drive? Esta ação não pode ser anulada."))
    return;
  const btn = $("#btn-reverter-drive");
  btn.disabled = true;
  try {
    await obterToken();
    const nome = window.APP_CONFIG.driveFileName;
    let fileId = meta.driveFileId;
    if (!fileId) {
      const q = encodeURIComponent(`name='${nome}'`);
      const lista = await (await driveFetch(
        `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,name)`)).json();
      fileId = lista.files?.[0]?.id || null;
    }
    if (!fileId) { mensagem("Não há dados guardados no Drive."); return; }
    const remoto = await (await driveFetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`)).json();
    estado = { itens: remoto?.itens || [], retratos: remoto?.retratos || [], fire: remoto?.fire };
    meta.driveFileId = fileId;
    meta.ultimoSync = new Date().toISOString();
    ultimoRemoto = JSON.parse(JSON.stringify(estado)); cloudPending = 0;
    await guardar(); desenhar();
    mensagem("Alterações locais descartadas. Dados carregados do Google Drive.");
  } catch (e) {
    mensagem("Reversão falhou: " + e.message);
  } finally {
    btn.disabled = false;
  }
}

/* ---------- arranque ---------- */

/* ---------- Bloqueio por impressão digital (WebAuthn) ---------- */
const CHAVE_BLOQUEIO = "pl-bloqueio-cred";
const CHAVE_BLOQUEIO_TEMPO = "pl-bloqueio-minutos";
const CHAVE_DESBLOQUEADO_ATE = "pl-desbloqueado-ate";
function b64url(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function deB64url(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
async function ativarBloqueio() {
  if (!window.PublicKeyCredential) { mensagem("Este aparelho/browser não suporta impressão digital na web."); return false; }
  try {
    const cred = await navigator.credentials.create({ publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "Património Líquido" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "utilizador", displayName: "Utilizador" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
      timeout: 60000
    }});
    localStorage.setItem(CHAVE_BLOQUEIO, b64url(cred.rawId));
    mensagem("Bloqueio por impressão digital ativado.");
    return true;
  } catch (e) { mensagem("Não foi possível ativar: " + e.message); return false; }
}
async function desbloquear() {
  const id = localStorage.getItem(CHAVE_BLOQUEIO);
  if (!id) return true;
  try {
    await navigator.credentials.get({ publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: "public-key", id: deB64url(id) }],
      userVerification: "required",
      timeout: 60000
    }});
    $("#ecra-bloqueio").hidden = true;
    ultimoDesbloqueio = Date.now();
    const minutos = Number(localStorage.getItem(CHAVE_BLOQUEIO_TEMPO) || 0);
    if (minutos > 0) localStorage.setItem(CHAVE_DESBLOQUEADO_ATE, String(Date.now() + minutos * 60000));
    return true;
  } catch (e) {
    $("#bloqueio-erro").textContent = "Não desbloqueado. Tenta outra vez.";
    return false;
  }
}
let aVerificarBloqueio = false;
let ultimoDesbloqueio = 0;
async function verificarBloqueio() {
  if (aVerificarBloqueio || !$("#ecra-bloqueio").hidden) return;
  if (Date.now() - ultimoDesbloqueio < 10000) return;
  if (!localStorage.getItem(CHAVE_BLOQUEIO)) return;
  const minutos = Number(localStorage.getItem(CHAVE_BLOQUEIO_TEMPO) || 0);
  if (minutos > 0 && Number(localStorage.getItem(CHAVE_DESBLOQUEADO_ATE) || 0) > Date.now()) return;
  aVerificarBloqueio = true;
  try {
    $("#ecra-bloqueio").hidden = false;
    await desbloquear();
    while (!$("#ecra-bloqueio").hidden) await new Promise((r) => setTimeout(r, 300));
  } finally { aVerificarBloqueio = false; }
}
async function iniciar() {
  $("#btn-desbloquear").addEventListener("click", desbloquear);
  await verificarBloqueio();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") verificarBloqueio();
  });
  window.addEventListener("pageshow", verificarBloqueio);
  window.addEventListener("focus", verificarBloqueio);
  const dados = await bdLer("dados");
  const metaGuardada = await bdLer("meta");
  if (dados) estado = dados;
  if (metaGuardada) meta = { ...meta, ...metaGuardada };
  desenhar();
  verificarUpdatesCloud();
  await carregarTaxas();
  desenhar();

  $("#btn-ocultar").addEventListener("click", async () => {
    meta.ocultar = !meta.ocultar; await guardar(); desenhar();
  });
  $("#btn-novo").addEventListener("click", () => abrirItem(null));
  $("#btn-atualizar").addEventListener("click", abrirAtualizar);
  $("#btn-retrato").addEventListener("click", guardarRetrato);
  const guardarFire = async () => {
    const cfg = fireConfig();
    for (const [campo, sel] of FIRE_CAMPOS) {
      const v = parseFloat($(sel).value.replace(",", "."));
      if (!Number.isNaN(v)) cfg[campo] = v;
    }
    cfg.excluirImovel = $("#fire-excluir-imovel").checked;
    cfg.nascimento = $("#fire-nascimento").value || null;
    estado.fire = { ...cfg, atualizadoEm: Date.now() };
    await guardar(); desenhar();
  };
  for (const [, sel] of FIRE_CAMPOS) $(sel).addEventListener("change", guardarFire);
  $("#fire-excluir-imovel").addEventListener("change", guardarFire);
  $("#fire-nascimento").addEventListener("change", guardarFire);
  document.querySelectorAll(".dica-btn").forEach((b) => {
    b.addEventListener("click", (ev) => {
      ev.preventDefault();
      $("#dlg-dica-titulo").textContent =
        (b.getAttribute("aria-label") || "").replace("Explicação: ", "");
      $("#dlg-dica-texto").textContent = b.dataset.dica;
      $("#dlg-dica").showModal();
    });
  });
  $("#btn-fechar-dica").addEventListener("click", () => $("#dlg-dica").close());
  $("#btn-fechar-retrato").addEventListener("click", () => $("#dlg-retrato").close());
  $("#btn-apagar-retrato").addEventListener("click", async () => {
    if (!retratoAberto || !confirm("Apagar o retrato de " + retratoAberto.data + "? Esta ação não pode ser anulada.")) return;
    retratoAberto.apagado = true; retratoAberto.atualizadoEm = Date.now();
    retratoAberto = null;
    await guardar(); $("#dlg-retrato").close(); desenhar(); mensagem("Retrato apagado.");
  });
  $("#dlg-dica").addEventListener("click", (ev) => {
    if (ev.target === ev.currentTarget) ev.currentTarget.close();
  });
  $("#form-item").addEventListener("submit", guardarItem);
  $("#form-atualizar").addEventListener("submit", guardarSaldos);
  $("#form-importar").addEventListener("submit", confirmarImportacao);
  $("#btn-apagar-item").addEventListener("click", async () => {
    if (!itemEmEdicao || !confirm("Apagar “" + itemEmEdicao.nome + "”?")) return;
    itemEmEdicao.apagado = true; itemEmEdicao.atualizadoEm = Date.now();
    await guardar(); $("#dlg-item").close(); desenhar(); mensagem("Item apagado.");
  });
  document.querySelectorAll("[data-fechar]").forEach((b) =>
    b.addEventListener("click", () => b.closest("dialog").close()));
  $("#btn-sync").addEventListener("click", sincronizar);
  $("#f-client-id").value = clientIdGoogle();
  $("#btn-guardar-client-id").addEventListener("click", () => {
    const v = $("#f-client-id").value.trim();
    if (v) localStorage.setItem("pl-client-id", v);
    else localStorage.removeItem("pl-client-id");
    sessionStorage.removeItem("pl-token");
    desenhar();
    mensagem(v ? "Client ID guardado neste aparelho." : "Client ID removido.");
  });
  $("#btn-reverter-drive").addEventListener("click", reverterDoDrive);
  const selBloqueio = $("#f-bloqueio-tempo");
  const valorBloqueio = () => localStorage.getItem(CHAVE_BLOQUEIO)
    ? (localStorage.getItem(CHAVE_BLOQUEIO_TEMPO) || "0") : "off";
  selBloqueio.value = valorBloqueio();
  selBloqueio.addEventListener("change", async (e) => {
    const v = e.target.value;
    if (v === "off") {
      if (localStorage.getItem(CHAVE_BLOQUEIO) &&
          !confirm("Desativar o desbloqueio por impressão digital?")) {
        selBloqueio.value = valorBloqueio(); return;
      }
      localStorage.removeItem(CHAVE_BLOQUEIO);
      localStorage.removeItem(CHAVE_DESBLOQUEADO_ATE);
      mensagem("Bloqueio desativado.");
      return;
    }
    if (!localStorage.getItem(CHAVE_BLOQUEIO) && !(await ativarBloqueio())) {
      selBloqueio.value = "off"; return;
    }
    localStorage.setItem(CHAVE_BLOQUEIO_TEMPO, v);
    mensagem("Tempo de desbloqueio guardado.");
  });
  document.querySelectorAll("[data-periodo]").forEach((b) => {
    b.addEventListener("click", () => {
      periodoGraficos = b.dataset.periodo;
      document.querySelectorAll("[data-periodo]").forEach((x) => x.classList.toggle("ativo", x === b));
      desenhar();
    });
  });
  $("#btn-filtros").addEventListener("click", () => {
    const presentes = [...new Set(retratosAtivos().flatMap((r) => (r.itens || []).map((it) => it.tipo)))];
    $("#filtros-tipos").innerHTML = Object.entries(TIPOS)
      .filter(([chave]) => presentes.includes(chave))
      .map(([chave, t]) => `<label class="filtro-tipo">
        <input type="checkbox" data-filtro-tipo="${chave}" ${tiposExcluidos.has(chave) ? "" : "checked"}>
        ${escapar(t.nome)}</label>`).join("");
    document.querySelectorAll("[data-filtro-tipo]").forEach((c) => {
      c.addEventListener("change", () => {
        if (c.checked) tiposExcluidos.delete(c.dataset.filtroTipo);
        else tiposExcluidos.add(c.dataset.filtroTipo);
        desenhar();
      });
    });
    $("#dlg-filtros").showModal();
  });
  $("#btn-filtros-tudo").addEventListener("click", () => {
    tiposExcluidos.clear();
    document.querySelectorAll("[data-filtro-tipo]").forEach((c) => { c.checked = true; });
    desenhar();
  });
  $("#btn-fechar-filtros").addEventListener("click", () => $("#dlg-filtros").close());
  document.querySelectorAll(".menu-fundo button").forEach((b) => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".menu-fundo button").forEach((x) => x.classList.toggle("ativo", x === b));
      for (const v of ["home", "graficos", "fire", "config"]) $("#vista-" + v).hidden = v !== b.dataset.vista;
      window.scrollTo(0, 0);
    });
  });
  $("#btn-exportar-json").addEventListener("click", exportarJSON);
  $("#btn-exportar-csv").addEventListener("click", exportarCSV);
  $("#input-csv").addEventListener("change", (e) => {
    if (e.target.files[0]) importarCSV(e.target.files[0]);
    e.target.value = "";
  });
  $("#input-json").addEventListener("change", (e) => {
    if (e.target.files[0]) importarJSON(e.target.files[0]);
    e.target.value = "";
  });

  if ("serviceWorker" in navigator) {
    const registo = await navigator.serviceWorker.register("sw.js");
    registo.update();
    let recarregou = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (recarregou) return; recarregou = true; location.reload();
    });
  }
}
iniciar();
