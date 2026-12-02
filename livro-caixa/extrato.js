// Leitura de extrato bancário (OFX ou CSV) e comparação com os lançamentos.
// Tudo roda no aparelho: o arquivo do extrato não é enviado para lugar nenhum.
// Testado com os formatos do Bradesco e do Banco do Brasil.

const r2 = v => Math.round(v * 100) / 100;
const semAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// "1.234,56" | "-1234.56" | "R$ 1.234,56 D" | "(150,00)" -> número
export function valorBR(s) {
  s = String(s ?? '').trim();
  if (!s) return NaN;
  let neg = /^-|^\(.*\)$|\sD$|-$/i.test(s);
  s = s.replace(/R\$|\s|[()]|[CD]$/gi, '').replace(/-/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return isFinite(n) && s !== '' ? (neg ? -n : n) : NaN;
}

// "05/11/2026" | "05/11/26" | "2026-11-05" | "20261105..." -> "2026-11-05"
export function dataISO(s) {
  s = String(s || '').trim();
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s);
  if (m) { const a = m[3].length === 2 ? '20' + m[3] : m[3]; return `${a}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{4})(\d{2})(\d{2})/.exec(s); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

// bytes -> texto (UTF-8; se não for, Windows-1252, comum no Bradesco e no BB)
export function decodificar(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

const BANCOS = { '001': 'Banco do Brasil', '1': 'Banco do Brasil', '237': 'Bradesco' };

// ---------- OFX ----------
export function lerOFX(txt) {
  const tag = (bloco, t) => { const m = new RegExp('<' + t + '>([^<\\r\\n]*)', 'i').exec(bloco); return m ? m[1].trim() : ''; };
  const itens = [];
  const re = /<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi;
  let m;
  while ((m = re.exec(txt))) {
    const b = m[1];
    const valor = valorBR(tag(b, 'TRNAMT')), data = dataISO(tag(b, 'DTPOSTED'));
    if (!data || !isFinite(valor) || Math.abs(valor) < 0.005) continue;
    const fitid = tag(b, 'FITID'), num = tag(b, 'CHECKNUM') || tag(b, 'REFNUM');
    const desc = [tag(b, 'NAME'), tag(b, 'MEMO')].filter((x, i, a) => x && a.indexOf(x) === i).join(' – ');
    itens.push({ data, valor: r2(valor), desc, doc: num || fitid, fitid });
  }
  const lista = /<BANKTRANLIST>([\s\S]*?)(<STMTTRN>|<\/BANKTRANLIST>)/i.exec(txt)?.[1] || '';
  const bal = /<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>)/i.exec(txt)?.[1] || '';
  const saldo = valorBR(tag(bal, 'BALAMT'));
  return {
    formato: 'OFX',
    banco: BANCOS[tag(txt, 'BANKID').replace(/^0+(?=\d{3})/, '')] || BANCOS[tag(txt, 'BANKID')] || tag(txt, 'ORG') || '',
    agencia: tag(txt, 'BRANCHID'), conta: tag(txt, 'ACCTID'),
    inicio: dataISO(tag(lista, 'DTSTART')), fim: dataISO(tag(lista, 'DTEND')),
    saldo: isFinite(saldo) ? r2(saldo) : null, dataSaldo: dataISO(tag(bal, 'DTASOF')),
    itens
  };
}

// ---------- CSV ----------
function linhasCSV(txt, sep) {
  const linhas = []; let campo = '', linha = [], aspas = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (aspas) { if (c === '"') { if (txt[i + 1] === '"') { campo += '"'; i++; } else aspas = false; } else campo += c; }
    else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && txt[i + 1] === '\n') i++; linha.push(campo); linhas.push(linha); linha = []; campo = ''; }
    else campo += c;
  }
  if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
  return linhas.map(l => l.map(x => x.trim()));
}

export function lerCSV(txt) {
  const primeiras = txt.split(/\r?\n/).slice(0, 30).join('\n');
  const sep = (primeiras.match(/;/g) || []).length >= (primeiras.match(/,/g) || []).length / 2 ? ';' : ',';
  const linhas = linhasCSV(txt, sep);
  const hi = linhas.findIndex(l => l.some(c => /^data\b/.test(semAcento(c))) && l.some(c => /valor|credito|debito/.test(semAcento(c))));
  if (hi < 0) throw new Error('Não encontrei as colunas "Data" e "Valor" (ou "Crédito"/"Débito") no arquivo.');
  const cab = linhas[hi].map(semAcento);
  const col = (re, evita) => cab.findIndex(c => re.test(c) && !(evita && evita.test(c)));
  const cData = cab.indexOf('data') >= 0 ? cab.indexOf('data') : col(/^data/, /balancete/);
  const cDescs = cab.map((c, i) => /historico|lancamento|descricao|detalhe/.test(c) && !/tipo/.test(c) ? i : -1).filter(i => i >= 0);
  const cDoc = col(/doc/), cValor = col(/^valor/), cCred = col(/credito/), cDeb = col(/debito/), cTipo = col(/tipo/), cSaldo = col(/^saldo/);
  const ehSaldo = d => /^s ?a ?l ?d ?o\b|saldo (anterior|do dia|final|atual|disponivel)|^total/i.test(semAcento(d));
  const itens = []; let saldo = null, dataSaldo = null, ultimo = null;
  for (const l of linhas.slice(hi + 1)) {
    const data = dataISO(l[cData]);
    const desc = cDescs.map(i => l[i]).filter(Boolean).join(' – ');
    if (!data) { // linha de continuação (Bradesco quebra o histórico em duas linhas)
      if (ultimo && desc && !l.some((c, i) => i !== cDescs[0] && isFinite(valorBR(c)))) ultimo.desc += ' – ' + desc;
      continue;
    }
    let v;
    if (cValor >= 0) {
      v = valorBR(l[cValor]);
      if (cTipo >= 0 && /saida|debito/.test(semAcento(l[cTipo])) && v > 0) v = -v;
    } else {
      const c = valorBR(l[cCred]), d = valorBR(l[cDeb]);
      v = (isFinite(c) ? c : 0) - (isFinite(d) ? Math.abs(d) : 0);
    }
    if (cSaldo >= 0 && isFinite(valorBR(l[cSaldo]))) { saldo = r2(valorBR(l[cSaldo])); dataSaldo = data; }
    if (ehSaldo(desc)) { if (isFinite(v) && cSaldo < 0) { saldo = r2(v); dataSaldo = data; } ultimo = null; continue; }
    if (!isFinite(v) || Math.abs(v) < 0.005) { ultimo = null; continue; }
    ultimo = { data, valor: r2(v), desc, doc: cDoc >= 0 ? l[cDoc] : '' };
    itens.push(ultimo);
  }
  const datas = itens.map(i => i.data).sort();
  return { formato: 'CSV', banco: '', inicio: datas[0] || null, fim: datas[datas.length - 1] || null, saldo, dataSaldo, itens };
}

export function lerExtrato(bytes, nomeArquivo = '') {
  const txt = decodificar(bytes);
  const ex = /<OFX>|OFXHEADER/i.test(txt) || /\.ofx$/i.test(nomeArquivo) ? lerOFX(txt) : lerCSV(txt);
  if (!ex.itens.length) throw new Error('Nenhuma movimentação encontrada no arquivo.');
  ex.itens.sort((a, b) => a.data < b.data ? -1 : a.data > b.data ? 1 : 0);
  ex.itens.forEach((it, i) => { it.n = i; });
  return ex;
}

// ---------- comparação ----------
// lancs: lançamentos da conta (id, data, valor, sinal, tipo, estornado, conciliado, doc_bancario)
// Resultado: bateram (item+lançamento), soExtrato (falta lançar), soLivro (não aparece no extrato)
const dias = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
export function comparar(ex, lancs, tolerancia = 5) {
  const livres = lancs.filter(l => l.tipo !== 'estorno' && !l.estornado);
  const usado = new Set(), par = new Map();
  const docs = new Map(); ex.itens.forEach(i => i.doc && docs.set(i.doc, (docs.get(i.doc) || 0) + 1));
  // 1) mesmo nº de documento já gravado (reimportação) e mesmo valor
  for (const it of ex.itens) {
    if (!it.doc || docs.get(it.doc) > 1) continue;
    const l = livres.find(l => !usado.has(l.id) && l.doc_bancario && String(l.doc_bancario).trim() === it.doc && Math.abs(r2(l.valor * l.sinal) - it.valor) < 0.005);
    if (l) { usado.add(l.id); par.set(it.n, l); }
  }
  // 2) mesmo valor e data próxima (o mais próximo primeiro; prefere os ainda não conferidos)
  const cand = [];
  for (const it of ex.itens) if (!par.has(it.n))
    for (const l of livres) if (!usado.has(l.id) && Math.abs(r2(l.valor * l.sinal) - it.valor) < 0.005) {
      const d = dias(l.data, it.data); if (d <= tolerancia) cand.push({ it, l, d: d + (l.conciliado ? 0.5 : 0) });
    }
  cand.sort((a, b) => a.d - b.d || a.l.id - b.l.id);
  for (const c of cand) if (!par.has(c.it.n) && !usado.has(c.l.id)) { par.set(c.it.n, c.l); usado.add(c.l.id); }

  const bateram = ex.itens.filter(i => par.has(i.n)).map(i => ({ item: i, lanc: par.get(i.n) }));
  const soExtrato = ex.itens.filter(i => !par.has(i.n));
  const ini = ex.inicio || ex.itens[0]?.data, fim = ex.fim || ex.itens[ex.itens.length - 1]?.data;
  const soLivro = livres.filter(l => !usado.has(l.id) && !l.conciliado && l.data >= ini && l.data <= fim);
  return { bateram, soExtrato, soLivro };
}

// sugestão de tipo e forma para lançar o que está só no extrato
export function sugerir(it) {
  const d = semAcento(it.desc);
  const tarifa = it.valor < 0 && /tarifa|\btar\b|cesta|iof|juros|encargo|manut|anuidade|taxa/.test(d);
  const tipo = it.valor > 0 ? 'entrada' : tarifa ? 'tarifa' : 'saida';
  const forma = tarifa ? 'tarifa' : /pix/.test(d) ? 'pix' : /\bted\b|\bdoc\b|transf/.test(d) ? 'ted'
    : /boleto|cobranca|pagto|pagamento/.test(d) ? 'boleto' : /saque/.test(d) ? 'saque' : /deposito|dep\b/.test(d) ? 'deposito'
    : /cartao|debito visa|elo|maestro/.test(d) ? 'cartao' : 'outro';
  return { tipo, forma };
}
