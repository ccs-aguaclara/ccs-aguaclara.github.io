// =====================================================================
// MODO DE TESTE do Livro Caixa
// Imita o cliente do Supabase usado pelo app, guardando tudo no
// navegador (IndexedDB). Reproduz as regras do banco real (schema.sql):
// perfis, saldo da verba, estorno, proteção dos lançamentos, auditoria.
// Nada sai deste aparelho.
// =====================================================================

const NOME_DB = 'livro-caixa-teste';
const USUARIOS = {
  'lanca@teste': { id: 'u-lanca', email: 'lanca@teste', nome: 'Ana (teste – Lança)', perfil: 'lanca' },
  'consulta@teste': { id: 'u-consulta', email: 'consulta@teste', nome: 'Beto (teste – Consulta)', perfil: 'consulta' }
};

// ---------- IndexedDB mínimo ----------
function idb() {
  return new Promise((ok, erro) => {
    const r = indexedDB.open(NOME_DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error);
  });
}
async function idbGet(k) { const d = await idb(); return new Promise((ok, e) => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => ok(q.result); q.onerror = () => e(q.error); }); }
async function idbSet(k, v) { const d = await idb(); return new Promise((ok, e) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => ok(); t.onerror = () => e(t.error); }); }
async function idbClear() { const d = await idb(); return new Promise((ok, e) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').clear(); t.oncomplete = () => ok(); t.onerror = () => e(t.error); }); }

const vazio = () => ({ seq: {}, perfis: Object.values(USUARIOS).map(u => ({ id: u.id, nome: u.nome, email: u.email, perfil: u.perfil, criado_em: new Date().toISOString() })),
  contas: [], verbas: [], lancamentos: [], anexos: [], conciliacoes: [], auditoria: [], senhas: {} });

export async function criarClienteDemo() {
  let D = (await idbGet('dados')) || vazio();
  let sessao = (await idbGet('sessao')) || null;
  const ouvintes = [];
  const salvar = () => idbSet('dados', D);
  const agora = () => new Date().toISOString();
  const hojeLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const prox = t => (D.seq[t] = (D.seq[t] || 0) + 1);
  const r2 = v => Math.round(Number(v) * 100) / 100;
  const erro = m => ({ data: null, error: { message: m }, count: null });
  const uid = () => sessao?.user?.id || null;
  const perfil = () => { const p = D.perfis.find(p => p.id === uid()); return !p || p.trocar_senha ? 'pendente' : p.perfil; };
  D.senhas = D.senhas || {};
  const podeLer = () => ['consulta', 'lanca'].includes(perfil());
  const podeLancar = () => perfil() === 'lanca';
  const RLS = 'new row violates row-level security policy (modo de teste: perfil sem permissão)';
  const auditar = (tabela, reg, acao, antes) => D.auditoria.push({ id: prox('auditoria'), tabela, registro_id: String(reg.id), acao,
    dados: acao === 'UPDATE' ? { antes, depois: reg } : reg, usuario: uid(), quando: agora() });

  // ---------- regras (equivalentes aos triggers do schema.sql) ----------
  const flag = { transferindo: false, desfazendo: false };
  const dBR = d => d.split('-').reverse().join('/');
  const somaDias = n => { const d = new Date(hojeLocal() + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const saldoVerba = id => r2(D.lancamentos.filter(l => l.verba_id === id).reduce((s, l) => s + l.valor * l.sinal, 0));
  function inserirLanc(n) {
    const v = D.verbas.find(x => x.id === Number(n.verba_id));
    if (!v || v.conta_id !== Number(n.conta_id)) throw new Error('A verba escolhida não pertence a esta conta.');
    const l = { data: n.data || hojeLocal(), conta_id: Number(n.conta_id), verba_id: Number(n.verba_id), tipo: n.tipo, valor: r2(n.valor),
      descricao: n.descricao || '', favorecido: n.favorecido || '', forma: n.forma || 'pix', doc_bancario: n.doc_bancario || '', doc_fiscal: n.doc_fiscal || '',
      transferencia_id: n.transferencia_id || null, estorno_de: n.estorno_de || null, estornado: false, conciliado: false, conciliado_em: null, conciliado_por: null,
      criado_por: uid(), criado_em: agora() };
    if (!(l.valor > 0)) throw new Error('O valor deve ser maior que zero.');
    for (const k of ['descricao', 'favorecido', 'forma', 'doc_bancario', 'doc_fiscal']) if (n[k] === null) throw new Error(`O campo ${k} não pode ser nulo.`);
    if (l.tipo === 'estorno') {
      const o = D.lancamentos.find(x => x.id === l.estorno_de);
      if (!o) throw new Error('Estorno sem lançamento de origem.');
      if (o.estornado) throw new Error('Este lançamento já foi estornado.');
      if (o.transferencia_id && !flag.desfazendo) throw new Error('Para transferências, use "Desfazer transferência".');
      Object.assign(l, { categoria: o.categoria, sinal: -o.sinal, valor: o.valor, conta_id: o.conta_id, verba_id: o.verba_id, transferencia_id: null });
    } else {
      if (['transferencia_saida', 'transferencia_entrada'].includes(l.tipo)) { if (!flag.transferindo) throw new Error('Transferências só podem ser feitas pela opção Transferir.'); }
      else l.transferencia_id = null;
      l.estorno_de = null;
      const c = D.contas.find(x => x.id === l.conta_id);
      if (v.encerrada) throw new Error(`A verba "${v.nome}" está encerrada. Reabra a verba para lançar nela.`);
      if (c.ativa === false) throw new Error(`A conta "${c.apelido}" está inativa.`);
      if (l.data < c.data_saldo_inicial) throw new Error(`Data anterior ao saldo inicial da conta (${dBR(c.data_saldo_inicial)}).`);
      if (l.data > somaDias(60)) throw new Error(`Data muito no futuro (${dBR(l.data)}). Confira a data.`);
      l.categoria = { entrada: 'entrada', saida: 'saida', tarifa: 'saida' }[l.tipo] || 'transferencia';
      l.sinal = ['entrada', 'transferencia_entrada'].includes(l.tipo) ? 1 : -1;
    }
    const fech = D.conciliacoes.filter(k => k.conta_id === l.conta_id && k.fechada).map(k => k.mes).sort().pop();
    if (fech && l.data.slice(0, 7) <= fech.slice(0, 7))
      throw new Error(`O mês ${fech.slice(5, 7)}/${fech.slice(0, 4)} desta conta já foi conciliado e fechado. Para lançar com data até esse mês, reabra a conciliação.`);
    if (l.sinal === -1) { const s = saldoVerba(l.verba_id); if (s - l.valor < -0.005) throw new Error(`Saldo insuficiente na verba (saldo atual: ${s.toFixed(2).replace('.', ',')}).`); }
    l.id = prox('lancamentos'); D.lancamentos.push(l); auditar('lancamentos', l, 'INSERT');
    if (l.tipo === 'estorno') { D.lancamentos.find(x => x.id === l.estorno_de).estornado = true; l.estornado = true; }
    return l;
  }
  function inserir(t, n) {
    if (t === 'lancamentos') return inserirLanc(n);
    const r = { ...n, id: prox(t), criado_por: uid(), criado_em: agora() };
    if (t === 'contas') {
      Object.assign(r, { banco: n.banco || '', agencia: n.agencia || '', numero: n.numero || '', saldo_inicial: r2(n.saldo_inicial || 0), data_saldo_inicial: n.data_saldo_inicial || hojeLocal(), ativa: n.ativa ?? true });
      D.contas.push(r); auditar('contas', r, 'INSERT');
      const v = inserir('verbas', { conta_id: r.id, nome: 'Recursos livres', tipo: 'livre', finalidade: 'Recursos sem destinação vinculada' });
      if (r.saldo_inicial > 0) inserirLanc({ data: r.data_saldo_inicial, conta_id: r.id, verba_id: v.id, tipo: 'entrada', valor: r.saldo_inicial, descricao: 'Saldo inicial', forma: 'outro' });
      return r;
    }
    if (t === 'verbas') {
      if (!D.contas.some(c => c.id === Number(n.conta_id))) throw new Error('Conta inexistente.');
      Object.assign(r, { conta_id: Number(n.conta_id), tipo: n.tipo || 'outro', origem: n.origem || '', finalidade: n.finalidade || '', documento_ref: n.documento_ref || '',
        valor_previsto: n.valor_previsto ?? null, prazo_prestacao: n.prazo_prestacao || null, encerrada: false });
    }
    if (t === 'conciliacoes' && D.conciliacoes.some(c => c.conta_id === n.conta_id && c.mes === n.mes)) throw new Error('Já existe conciliação para esta conta e mês.');
    if (t === 'conciliacoes') r.fechada = !!n.fechada;
    if (t === 'anexos' && !D.lancamentos.some(l => l.id === Number(n.lancamento_id))) throw new Error('Lançamento inexistente.');
    D[t].push(r); auditar(t, r, 'INSERT'); return r;
  }
  function atualizar(t, r, mud) {
    const antes = { ...r };
    mud = { ...mud }; delete mud.criado_por; delete mud.criado_em; delete mud.id;
    const muda = k => k in mud && mud[k] !== r[k];
    if (t === 'perfis') {
      if (muda('email') || muda('trocar_senha')) throw new Error('Só o nome e o perfil podem ser alterados.');
      if (muda('perfil') && r.id === uid()) throw new Error('Você não pode alterar o seu próprio perfil. Peça a outra pessoa do perfil Lança.');
      if (r.perfil === 'lanca' && muda('perfil') && !D.perfis.some(p => p.perfil === 'lanca' && p.id !== r.id)) throw new Error('É preciso manter pelo menos uma pessoa no perfil Lança.');
    }
    if (t === 'contas' && (muda('saldo_inicial') || muda('data_saldo_inicial'))) throw new Error('O saldo inicial já foi lançado e não pode ser alterado. Faça um lançamento de ajuste.');
    if (t === 'verbas' && (muda('conta_id') || ('tipo' in mud && (mud.tipo === 'livre') !== (r.tipo === 'livre')))) throw new Error('A conta da verba e a verba "Recursos livres" não podem ser alteradas.');
    if (t === 'lancamentos' && (muda('estorno_de') || muda('transferencia_id'))) throw new Error('Vínculos de estorno e transferência não podem ser alterados.');
    if (t === 'lancamentos' && muda('estornado')) throw new Error('A marca de estornado não pode ser alterada manualmente.');
    if (t === 'lancamentos') for (const k of ['valor', 'tipo', 'conta_id', 'verba_id', 'data', 'sinal', 'categoria'])
      if (k in mud && mud[k] !== r[k]) throw new Error('Valor, tipo, data, conta e verba não podem ser alterados. Faça um estorno e lance de novo.');
    if (t === 'lancamentos') for (const k of ['descricao', 'favorecido', 'forma', 'doc_bancario', 'doc_fiscal'])
      if (k in mud && mud[k] == null) throw new Error(`O campo ${k} não pode ser nulo.`);
    Object.assign(r, mud); auditar(t, r, 'UPDATE', antes);
  }

  // ---------- visões ----------
  function visao(t) {
    if (t === 'v_saldo_verbas') return D.verbas.map(v => {
      const ls = D.lancamentos.filter(l => l.verba_id === v.id);
      const soma = c => r2(ls.filter(l => !c || l.categoria === c).reduce((s, l) => s + l.valor * l.sinal, 0));
      const recebido = soma('entrada');
      return { ...v, recebido, aplicado: -soma('saida'), transferencias: soma('transferencia'), saldo: soma(null),
        falta_receber: v.valor_previsto == null ? null : Math.max(r2(v.valor_previsto - recebido), 0) };
    });
    if (t === 'v_saldo_contas') return D.contas.map(c => {
      const ls = D.lancamentos.filter(l => l.conta_id === c.id);
      return { id: c.id, apelido: c.apelido, banco: c.banco, agencia: c.agencia, numero: c.numero, ativa: c.ativa,
        saldo: r2(ls.reduce((s, l) => s + l.valor * l.sinal, 0)), nao_conciliados: ls.filter(l => !l.conciliado && l.tipo !== 'estorno' && !l.estornado).length };
    });
    if (t === 'v_pendencias') return D.lancamentos.filter(l => l.categoria === 'saida' && l.tipo !== 'tarifa' && l.tipo !== 'estorno' && !l.estornado
      && !D.anexos.some(a => a.lancamento_id === l.id && ['nota_fiscal', 'recibo'].includes(a.tipo)));
    return D[t];
  }

  // ---------- construtor de consultas ----------
  class Q {
    constructor(t) { this.t = t; this.f = []; this.o = []; this.modo = 'select'; this.ret = false; this.um = null; this.anexos = null; this.cont = false; this.head = false; this.rg = null; this.lim = null; }
    select(cols = '*', op = {}) {
      if (this.modo === 'select') { this.cont = op.count === 'exact'; this.head = !!op.head; } else this.ret = true;
      const m = /anexos\(([^)]*)\)/.exec(cols || ''); if (m) this.anexos = m[1]; return this;
    }
    insert(v) { this.modo = 'insert'; this.val = v; return this; }
    update(v) { this.modo = 'update'; this.val = v; return this; }
    delete() { this.modo = 'delete'; return this; }
    eq(c, v) { this.f.push(r => r[c] === v || String(r[c]) === String(v)); return this; }
    neq(c, v) { this.f.push(r => String(r[c]) !== String(v)); return this; }
    in(c, a) { const s = new Set(a.map(String)); this.f.push(r => s.has(String(r[c]))); return this; }
    gte(c, v) { this.f.push(r => r[c] >= v); return this; }
    lte(c, v) { this.f.push(r => r[c] <= v); return this; }
    order(c, op = {}) { this.o.push([c, op.ascending !== false]); return this; }
    range(a, b) { this.rg = [a, b]; return this; }
    limit(n) { this.lim = n; return this; }
    single() { this.um = 'single'; return this; }
    maybeSingle() { this.um = 'maybe'; return this; }
    then(ok, falha) { return this.exec().then(ok, falha); }
    async exec() {
      try {
        if (this.modo === 'insert') {
          if (!podeLancar()) return erro(RLS);
          const regs = (Array.isArray(this.val) ? this.val : [this.val]).map(v => inserir(this.t, v));
          await salvar(); return this.fim(this.ret ? regs : null);
        }
        if (this.modo === 'update') {
          if (!(this.t === 'perfis' ? podeLancar() : podeLancar())) return erro(RLS);
          const alvo = (D[this.t] || []).filter(r => this.f.every(f => f(r)));
          for (const r of alvo) atualizar(this.t, r, this.val);
          await salvar(); return { data: null, error: null };
        }
        if (this.modo === 'delete') return { data: null, error: null }; // nada é apagado
        let rows = (this.t === 'perfis' && !podeLer()) ? D.perfis.filter(p => p.id === uid()) : (podeLer() ? visao(this.t) : []);
        rows = rows.filter(r => this.f.every(f => f(r))).map(r => ({ ...r }));
        for (const [c, asc] of [...this.o].reverse()) rows.sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1));
        if (this.anexos) rows.forEach(r => { r.anexos = D.anexos.filter(a => a.lancamento_id === r.id).map(a => ({ ...a })); });
        const total = rows.length;
        if (this.rg) rows = rows.slice(this.rg[0], this.rg[1] + 1);
        if (this.lim != null) rows = rows.slice(0, this.lim);
        if (this.head) return { data: null, error: null, count: total };
        return { ...this.fim(rows), count: this.cont ? total : null };
      } catch (e) { return erro(e.message); }
    }
    fim(rows) {
      if (this.um === 'single') return rows && rows.length === 1 ? { data: rows[0], error: null } : erro('Registro não encontrado.');
      if (this.um === 'maybe') return { data: rows && rows[0] ? rows[0] : null, error: null };
      return { data: rows, error: null };
    }
  }

  // ---------- funções (rpc) ----------
  async function rpc(nome, p) {
    try {
      if (nome === 'saldo_conta_em') return { data: r2(D.lancamentos.filter(l => l.conta_id === Number(p.p_conta) && l.data <= p.p_data).reduce((s, l) => s + l.valor * l.sinal, 0)), error: null };
      if (!podeLancar()) return erro('Sem permissão para lançar.');
      if (nome === 'transferir') {
        if (p.p_verba_origem === p.p_verba_destino) return erro('Escolha verbas diferentes.');
        const o = D.verbas.find(v => v.id === p.p_verba_origem), d = D.verbas.find(v => v.id === p.p_verba_destino);
        const tid = (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
        if (!o || !d) return erro('Verba de origem ou destino não encontrada.');
        flag.transferindo = true;
        try {
        inserirLanc({ data: p.p_data, conta_id: o.conta_id, verba_id: o.id, tipo: 'transferencia_saida', valor: p.p_valor, descricao: p.p_descricao, forma: 'transferencia', transferencia_id: tid });
        inserirLanc({ data: p.p_data, conta_id: d.conta_id, verba_id: d.id, tipo: 'transferencia_entrada', valor: p.p_valor, descricao: p.p_descricao, forma: 'transferencia', transferencia_id: tid });
        } catch (e) { D.lancamentos = D.lancamentos.filter(l => l.transferencia_id !== tid); throw e; } finally { flag.transferindo = false; }
        await salvar(); return { data: tid, error: null };
      }
      if (nome === 'estornar') {
        if (!String(p.p_motivo || '').trim()) return erro('Informe o motivo do estorno.');
        const o = D.lancamentos.find(l => l.id === p.p_lancamento);
        if (!o) return erro('Lançamento não encontrado.');
        const n = inserirLanc({ data: hojeLocal(), conta_id: o.conta_id, verba_id: o.verba_id, tipo: 'estorno', valor: o.valor, descricao: 'Estorno: ' + (p.p_motivo || ''), forma: o.forma, estorno_de: o.id });
        await salvar(); return { data: n.id, error: null };
      }
      if (nome === 'desfazer_transferencia') {
        const tid = D.lancamentos.find(l => l.id === p.p_lancamento)?.transferencia_id;
        if (!tid) return erro('Este lançamento não é uma transferência.');
        const e = D.lancamentos.find(l => l.transferencia_id === tid && l.tipo === 'transferencia_entrada');
        const s = D.lancamentos.find(l => l.transferencia_id === tid && l.tipo === 'transferencia_saida');
        if (e.estornado || s.estornado) return erro('Esta transferência já foi desfeita.');
        const sd = saldoVerba(e.verba_id);
        if (sd - e.valor < -0.005) return erro(`Não dá para desfazer: a verba de destino já usou o dinheiro (saldo atual: ${sd.toFixed(2).replace('.', ',')}).`);
        if (!String(p.p_motivo || '').trim()) return erro('Informe o motivo.');
        flag.desfazendo = true;
        try { for (const o of [e, s]) inserirLanc({ data: hojeLocal(), conta_id: o.conta_id, verba_id: o.verba_id, tipo: 'estorno', valor: o.valor, descricao: 'Estorno: Transferência desfeita: ' + (p.p_motivo || ''), forma: o.forma, estorno_de: o.id }); } finally { flag.desfazendo = false; }
        await salvar(); return { data: tid, error: null };
      }
      return erro('Função desconhecida: ' + nome);
    } catch (e) { return erro(e.message); }
  }

  // ---------- fotos ----------
  const urls = new Map();
  const storage = { from: () => ({
    async upload(caminho, arquivo) { if (!podeLancar()) return erro(RLS); await idbSet('foto:' + caminho, arquivo); return { data: { path: caminho }, error: null }; },
    async download(caminho) { const b = await idbGet('foto:' + caminho); return b ? { data: b, error: null } : erro('Arquivo não encontrado.'); },
    async createSignedUrls(caminhos) {
      if (!podeLer()) return { data: [], error: null };
      const data = [];
      for (const c of caminhos) {
        if (!urls.has(c)) { const b = await idbGet('foto:' + c); if (b) urls.set(c, URL.createObjectURL(b)); }
        data.push({ path: c, signedUrl: urls.get(c) || null });
      }
      return { data, error: null };
    }
  }) };

  // ---------- login ----------
  const avisar = ev => setTimeout(() => ouvintes.forEach(f => f(ev, sessao)), 0);
  const auth = {
    async getSession() { return { data: { session: sessao }, error: null }; },
    onAuthStateChange(f) { ouvintes.push(f); return { data: { subscription: { unsubscribe() {} } } }; },
    async signInWithPassword({ email, password }) {
      const em = String(email).trim().toLowerCase();
      const u = USUARIOS[em] || D.perfis.find(p => p.email === em);
      if (!u || (D.senhas[u.id] && D.senhas[u.id] !== password)) return erro('Invalid login credentials');
      sessao = { user: { id: u.id, email: u.email } }; await idbSet('sessao', sessao); avisar('SIGNED_IN'); return { data: { session: sessao }, error: null };
    },
    async resetPasswordForEmail() { return erro('Indisponível no modo de teste.'); },
    async updateUser() { return erro('Indisponível no modo de teste.'); },
    async signOut() { sessao = null; await idbSet('sessao', null); avisar('SIGNED_OUT'); return { error: null }; }
  };

  // ---------- utilidades do modo de teste ----------
  const demo = {
    async apagarTudo() { await idbClear(); D = vazio(); sessao = null; urls.clear(); },
    async carregarExemplo() {
      const antes = sessao; sessao = { user: { id: 'u-lanca', email: 'lanca@teste' } };
      try {
        const c = inserir('contas', { apelido: 'Bradesco – conta movimento', banco: 'Bradesco', agencia: '1176', numero: '0000000-0', saldo_inicial: 2724.92, data_saldo_inicial: '2026-10-01' });
        const livre = D.verbas.find(v => v.conta_id === c.id && v.tipo === 'livre');
        const vj = inserir('verbas', { conta_id: c.id, nome: 'Alvará TJMS – Starlink (exemplo)', tipo: 'judicial', origem: 'TJMS – Vara Única (exemplo)',
          finalidade: '2 antenas Starlink + 12 meses de assinatura', documento_ref: 'Processo 0000000-00.0000.0.00.0000 (exemplo)', valor_previsto: 9700, prazo_prestacao: '2027-01-31' });
        const vd = inserir('verbas', { conta_id: c.id, nome: 'Doação empresa X – fardamento (exemplo)', tipo: 'doacao', origem: 'Empresa X (exemplo)', finalidade: 'Fardamento da PM', valor_previsto: 8000 });
        inserirLanc({ data: '2026-10-05', conta_id: c.id, verba_id: vj.id, tipo: 'entrada', valor: 9700, favorecido: 'TJMS', forma: 'ted', descricao: 'Repasse do alvará' });
        inserirLanc({ data: '2026-10-08', conta_id: c.id, verba_id: vj.id, tipo: 'saida', valor: 1643.06, favorecido: 'Loja de equipamentos (exemplo)', forma: 'pix', descricao: '2 kits Starlink Mini', doc_fiscal: 'NF-e 123' });
        inserirLanc({ data: '2026-10-10', conta_id: c.id, verba_id: vj.id, tipo: 'saida', valor: 678, favorecido: 'Starlink', forma: 'pix', descricao: '1ª mensalidade das 2 antenas' });
        inserirLanc({ data: '2026-10-12', conta_id: c.id, verba_id: vd.id, tipo: 'entrada', valor: 4000, favorecido: 'Empresa X (exemplo)', forma: 'pix', descricao: '1ª parcela da doação' });
        inserirLanc({ data: '2026-10-15', conta_id: c.id, verba_id: livre.id, tipo: 'tarifa', valor: 2.5, favorecido: 'Banco', forma: 'tarifa', descricao: 'Tarifa bancária' });
        await salvar();
      } finally { sessao = antes; }
    }
  };

  // ---------- função "usuarios" (no Supabase real roda no servidor) ----------
  const senhaProvisoria = () => {
    const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (;;) { const s = Array.from(crypto.getRandomValues(new Uint32Array(12)), x => a[x % a.length]).join('');
      if (/[2-9]/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`; }
  };
  const functions = {
    async invoke(nome, { body } = {}) {
      const falha = m => ({ data: { erro: m }, error: null });
      if (nome !== 'usuarios') return falha('Função desconhecida.');
      const eu = D.perfis.find(p => p.id === uid()); if (!eu) return falha('Sessão expirada. Entre de novo.');
      const reg = (id, acao, dados) => D.auditoria.push({ id: prox('auditoria'), tabela: 'usuarios', registro_id: id, acao, dados, usuario: uid(), quando: agora() });
      const soLanca = eu.perfil === 'lanca' && !eu.trocar_senha;
      if (body?.acao === 'criar') {
        if (!soLanca) return falha('Só o perfil Lança pode fazer isso.');
        const nomeP = String(body.nome || '').trim().slice(0, 80), email = String(body.email || '').trim().toLowerCase();
        if (!nomeP) return falha('Informe o nome.');
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return falha('E-mail inválido.');
        if (!['consulta', 'lanca'].includes(body.perfil)) return falha('Perfil inválido.');
        if (USUARIOS[email] || D.perfis.some(p => p.email === email)) return falha('Já existe um acesso com esse e-mail. Se a pessoa esqueceu a senha, use "Gerar nova senha" na lista.');
        const p = { id: 'u-' + Date.now().toString(36), nome: nomeP, email, perfil: body.perfil, trocar_senha: true, criado_em: agora() };
        const senha = senhaProvisoria(); D.perfis.push(p); D.senhas[p.id] = senha;
        reg(p.id, 'USUARIO_CRIADO', { nome: nomeP, email, perfil: body.perfil }); await salvar();
        return { data: { ok: true, id: p.id, senha }, error: null };
      }
      if (body?.acao === 'nova_senha') {
        if (!soLanca) return falha('Só o perfil Lança pode fazer isso.');
        if (body.id === eu.id) return falha('Para trocar a sua própria senha use "Trocar minha senha".');
        const alvo = D.perfis.find(p => p.id === body.id); if (!alvo) return falha('Usuário não encontrado.');
        if (alvo.perfil === 'inativo') return falha('Esse acesso está desativado. Mude o perfil antes de gerar senha.');
        const senha = senhaProvisoria(); D.senhas[alvo.id] = senha; alvo.trocar_senha = true;
        reg(alvo.id, 'SENHA_PROVISORIA', { nome: alvo.nome, email: alvo.email }); await salvar();
        return { data: { ok: true, senha }, error: null };
      }
      if (body?.acao === 'definir_senha') {
        const atual = String(body.senha_atual || ''), nova = String(body.senha_nova || '');
        if (nova.length < 8) return falha('A nova senha precisa ter pelo menos 8 caracteres.');
        if (nova === atual) return falha('A nova senha precisa ser diferente da atual.');
        if (D.senhas[eu.id] && D.senhas[eu.id] !== atual) return falha('Senha atual incorreta.');
        D.senhas[eu.id] = nova; eu.trocar_senha = false;
        reg(eu.id, 'SENHA_DEFINIDA', { nome: eu.nome }); await salvar();
        return { data: { ok: true }, error: null };
      }
      return falha('Ação desconhecida.');
    }
  };

  return { auth, from: t => new Q(t), rpc, storage, functions, demo };
}
