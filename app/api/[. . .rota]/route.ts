// JobHunter Auto — backend em UM arquivo. Caminho no repositório: app/api/[...rota]/route.ts
// APAGUE no mesmo envio: app/api/automation/start/route.ts e app/api/webhooks/syncpay/route.ts
// (rotas fixas têm prioridade sobre esta). /api/checkout continua no arquivo original.
//
//   POST /api/automation/start                 botão "Iniciar busca" do painel (mesmo contrato)
//   POST /api/webhooks/syncpay                 pagamento Pix
//   GET/POST /api/jobhunter/painel             Gmail, nome, filtros, pausar, histórico
//   POST /api/jobhunter/{start,stop,resolve}   e /gmail/{connect,disconnect}
//   GET  /api/jobhunter/gmail/callback         retorno do Google
//   POST /api/jobhunter/internal/{ingest,tick,send,verify}   n8n
import { NextResponse } from 'next/server'
import { createHmac, randomBytes, timingSafeEqual, createPublicKey, verify as verificarAssinatura } from 'crypto'
import { inflateRawSync } from 'zlib'
import { createClient, createAdminClient } from '@/lib/supabase/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

const supabaseAdmin = (): any => createAdminClient()

// ====================================================== zip
// Leitor mínimo de ZIP (diretório central) usando só node:zlib — sem dependências.
// Suporta métodos "stored" e "deflate"; recusa ZIP64 e arquivos criptografados.

type EntradaZip = { nome: string; dados: Buffer };

function lerZip(bytes: Uint8Array, opc: { maxArquivo: number; maxTotal?: number }): EntradaZip[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP inválido: diretório central não encontrado");
  const total = b.readUInt16LE(eocd + 10);
  const cdOff = b.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdOff === 0xffffffff) throw new Error("ZIP64 não suportado");

  const saida: EntradaZip[] = [];
  let acumulado = 0;
  let p = cdOff;
  for (let n = 0; n < total; n++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new Error("ZIP corrompido (entrada do diretório)");
    const flags = b.readUInt16LE(p + 8);
    const metodo = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const usize = b.readUInt32LE(p + 24);
    const nl = b.readUInt16LE(p + 28);
    const el = b.readUInt16LE(p + 30);
    const cl = b.readUInt16LE(p + 32);
    const lho = b.readUInt32LE(p + 42);
    const nome = b.toString("utf8", p + 46, p + 46 + nl);
    p += 46 + nl + el + cl;
    if (nome.endsWith("/")) continue;
    if (flags & 1) throw new Error("ZIP criptografado não suportado");
    if (csize === 0xffffffff || usize === 0xffffffff || lho === 0xffffffff) throw new Error("ZIP64 não suportado");
    if (usize > opc.maxArquivo) continue; // arquivo gigante: ignorado (limite de memória)
    if (lho + 30 > b.length || b.readUInt32LE(lho) !== 0x04034b50) throw new Error("ZIP corrompido (cabeçalho local)");
    const ini = lho + 30 + b.readUInt16LE(lho + 26) + b.readUInt16LE(lho + 28);
    if (ini + csize > b.length) throw new Error("ZIP truncado");
    const comp = b.subarray(ini, ini + csize);
    let dados: Buffer;
    if (metodo === 0) dados = Buffer.from(comp);
    else if (metodo === 8) dados = inflateRawSync(comp, { maxOutputLength: opc.maxArquivo }); // protege de "zip bomb"
    else throw new Error(`método de compressão ${metodo} não suportado`);
    acumulado += dados.length;
    if (opc.maxTotal && acumulado > opc.maxTotal) throw new Error("conteúdo descompactado excede o limite total");
    saida.push({ nome, dados });
  }
  return saida;
}

// ====================================================== seasonal
// Porta para TypeScript da lógica de feeds/campos/filtros do MSMailer.js
// (SJMailer 1.0): baixa os feeds oficiais, junta pelo número do caso,
// detecta os nomes de campo e devolve vagas padronizadas.

const URL_FEED = "https://api.seasonaljobs.dol.gov/datahub-search/sjCaseData/zip/";
const USER_AGENT = "JobHunterAuto/1.0 (candidaturas por e-mail; contato via site)";
const RE_CASO = /H-[34]00-\d{5}-\d{6}/;
const FEEDS = ["jo", "h2a", "h2b"] as const;

// ---------------------------------------------------------------- utilitários
function semAcento(s: unknown): string {
  return String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function norm(s: unknown): string {
  return semAcento(s).toLowerCase().replace(/\s+/g, " ").trim();
}
const chaveNorm = (k: string) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
const texto = (v: unknown): string => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
function numero(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = parseFloat(String(v).replace(/[$,\s]/g, ""));
  return isFinite(n) ? n : null;
}
function simNao(v: unknown): boolean | null {
  if (v == null) return null;
  const s = String(v).trim().toLowerCase();
  if (["y", "yes", "true", "1", "sim", "s"].includes(s)) return true;
  if (["n", "no", "false", "0", "nao", "não"].includes(s)) return false;
  return null;
}
function parseData(v: unknown): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") {
    if (v > 1e12) return v;
    if (v > 1e9) return v * 1000;
    return null;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return Date.UTC(+m[3], +m[1] - 1, +m[2]);
  if (/^\d{10,13}$/.test(s)) return parseData(+s);
  const t = Date.parse(s);
  return isNaN(t) ? null : t;
}
function suavizarCaixa(s: unknown): string {
  const t = texto(s);
  if (t.length > 3 && t === t.toUpperCase() && /[A-Z]/.test(t)) {
    const esp: Record<string, string> = { llc: "LLC", llp: "LLP", lp: "LP", usa: "USA", us: "US", dba: "DBA", ii: "II", iii: "III", iv: "IV" };
    return t.toLowerCase().replace(/[a-z0-9']+/g, (w) => esp[w] || w.charAt(0).toUpperCase() + w.slice(1));
  }
  return t;
}
const limparEmpresa = (s: unknown) => texto(s).replace(/\s*\([^)]*[#0-9][^)]*\)\s*$/, "").trim();

const ESTADOS =
  "AL:Alabama,AK:Alaska,AZ:Arizona,AR:Arkansas,CA:California,CO:Colorado,CT:Connecticut,DE:Delaware,DC:District of Columbia,FL:Florida,GA:Georgia,HI:Hawaii,ID:Idaho,IL:Illinois,IN:Indiana,IA:Iowa,KS:Kansas,KY:Kentucky,LA:Louisiana,ME:Maine,MD:Maryland,MA:Massachusetts,MI:Michigan,MN:Minnesota,MS:Mississippi,MO:Missouri,MT:Montana,NE:Nebraska,NV:Nevada,NH:New Hampshire,NJ:New Jersey,NM:New Mexico,NY:New York,NC:North Carolina,ND:North Dakota,OH:Ohio,OK:Oklahoma,OR:Oregon,PA:Pennsylvania,RI:Rhode Island,SC:South Carolina,SD:South Dakota,TN:Tennessee,TX:Texas,UT:Utah,VT:Vermont,VA:Virginia,WA:Washington,WV:West Virginia,WI:Wisconsin,WY:Wyoming,PR:Puerto Rico,GU:Guam,VI:Virgin Islands,AS:American Samoa,MP:Northern Mariana Islands";
const SIGLA_POR_NOME: Record<string, string> = {};
const NOME_POR_SIGLA: Record<string, string> = {};
ESTADOS.split(",").forEach((par) => {
  const i = par.indexOf(":");
  SIGLA_POR_NOME[norm(par.slice(i + 1))] = par.slice(0, i);
  NOME_POR_SIGLA[par.slice(0, i)] = par.slice(i + 1);
});
function siglaOuTexto(v: unknown): string {
  const t = texto(v);
  if (!t) return "";
  const up = t.toUpperCase();
  if (NOME_POR_SIGLA[up]) return up;
  return SIGLA_POR_NOME[norm(t)] || t;
}

// ---------------------------------------------------------------- e-mails
function emailValido(e: string): boolean {
  if (!/^[a-z0-9._%+\-]+@[a-z0-9\-]+(\.[a-z0-9\-]+)*\.[a-z]{2,}$/.test(e) || e.length > 254) return false;
  const dom = e.split("@")[1];
  if (/\.(gov|mil)$/.test(dom)) return false; // nunca escreve para órgãos do governo
  if (/^(none|n\/a|na|noemail|no-reply|noreply|donotreply)@/.test(e)) return false;
  if (/@(example|test)\./.test(e)) return false;
  return true;
}
// Só aceita "palavras" inteiras que sejam endereços válidos (nunca corta).
function extrairEmail(v: unknown): string {
  if (v == null) return "";
  const toks = String(v).split(/[\s,;<>()\[\]"]+/);
  for (const tk of toks) {
    const e = tk.replace(/^(mailto:|e-?mail:)/i, "").replace(/[.:]+$/, "").toLowerCase();
    if (e.indexOf("@") > 0 && emailValido(e)) return e;
  }
  return "";
}

// ---------------------------------------------------------------- limites
const num = (v: string | undefined, d: number) => (v && isFinite(+v) && +v > 0 ? +v : d);
const LIMITES = {
  tentativaMs: () => num(process.env.FEED_ATTEMPT_TIMEOUT_MS, 60_000), // por download
  feedMs: () => num(process.env.FEED_TOTAL_TIMEOUT_MS, 150_000), // por feed (todas as tentativas)
  maxZipBytes: () => num(process.env.FEED_MAX_ZIP_BYTES, 120 * 1024 * 1024), // compactado
  maxArquivoBytes: () => num(process.env.FEED_MAX_UNZIPPED_BYTES, 350 * 1024 * 1024), // por arquivo descompactado
};

// ---------------------------------------------------------------- feeds
function acharLista(obj: any, prof: number): Record<string, any>[] {
  if (Array.isArray(obj)) return obj.filter((x) => x && typeof x === "object" && !Array.isArray(x));
  if (obj && typeof obj === "object" && prof < 4) {
    let melhor: Record<string, any>[] = [];
    for (const k of Object.keys(obj)) {
      const r = acharLista(obj[k], prof + 1);
      if (r.length > melhor.length) melhor = r;
    }
    return melhor.length ? melhor : prof === 0 ? [obj] : [];
  }
  return [];
}
function registrosDeTexto(txt: string): Record<string, any>[] {
  let obj: any = null;
  try {
    obj = JSON.parse(txt);
  } catch {
    obj = null;
  }
  if (obj === null) {
    const regs: Record<string, any>[] = [];
    for (const l of txt.split(/\r?\n/)) {
      const t = l.trim();
      if (!t) continue;
      try {
        const o = JSON.parse(t);
        if (o && typeof o === "object") regs.push(o);
      } catch {
        /* ignora linha ruim */
      }
    }
    return regs;
  }
  return acharLista(obj, 0);
}
function registrosDeBytes(bytes: Uint8Array): Record<string, any>[] {
  if (bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const regs: Record<string, any>[] = [];
    const maxArq = LIMITES.maxArquivoBytes();
    for (const e of lerZip(bytes, { maxArquivo: maxArq, maxTotal: maxArq * 2 })) {
      for (const r of registrosDeTexto(e.dados.toString("utf8"))) regs.push(r);
    }
    return regs;
  }
  return registrosDeTexto(Buffer.from(bytes).toString("utf8"));
}
const dataISO = (ms: number) => new Date(ms).toISOString().slice(0, 10);

async function lerComLimite(res: Response, maximo: number): Promise<Uint8Array> {
  const len = Number(res.headers.get("content-length") || 0);
  if (len > maximo) throw new Error(`arquivo de ${Math.round(len / 1048576)} MB excede o limite de ${Math.round(maximo / 1048576)} MB`);
  if (!res.body) {
    const b = new Uint8Array(await res.arrayBuffer());
    if (b.length > maximo) throw new Error("arquivo excede o limite de tamanho");
    return b;
  }
  const leitor = res.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.length;
    if (total > maximo) {
      await leitor.cancel().catch(() => {});
      throw new Error(`arquivo excede o limite de ${Math.round(maximo / 1048576)} MB`);
    }
    partes.push(value);
  }
  const saida = new Uint8Array(total);
  let o = 0;
  for (const p of partes) {
    saida.set(p, o);
    o += p.length;
  }
  return saida;
}

// Baixa os bytes de UM feed (hoje, ontem, anteontem), com timeouts e limite de tamanho.
async function baixarFeed(nome: string): Promise<{ bytes: Uint8Array; dia: string }> {
  const fim = Date.now() + LIMITES.feedMs();
  let ultimoErro = "sem resposta";
  for (let dias = 0; dias < 3; dias++) {
    const restante = fim - Date.now();
    if (restante < 5000) {
      ultimoErro = "tempo total do feed esgotado";
      break;
    }
    const dia = dataISO(Date.now() - dias * 86400000);
    try {
      const res = await fetch(`${URL_FEED}${nome}/${dia}`, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/zip, application/json;q=0.9, */*;q=0.5" },
        signal: AbortSignal.timeout(Math.min(LIMITES.tentativaMs(), restante)),
      });
      if (!res.ok) {
        ultimoErro = `HTTP ${res.status} (${dia})`;
        continue;
      }
      const bytes = await lerComLimite(res, LIMITES.maxZipBytes());
      const ok = bytes.length > 3 && ((bytes[0] === 0x50 && bytes[1] === 0x4b) || bytes[0] === 0x5b || bytes[0] === 0x7b);
      if (!ok) {
        ultimoErro = `resposta inesperada (${dia})`;
        continue;
      }
      return { bytes, dia };
    } catch (e: any) {
      ultimoErro = `${e?.message || String(e)} (${dia})`;
    }
  }
  throw new Error(`feed ${nome}: ${ultimoErro}`);
}

// ---------------------------------------------------------------- unificação
type Reg = { caso: string; o: string[]; d: Record<string, any> };
function achatar(obj: any, saida: Record<string, any>, caminho: string, prof: number): void {
  if (obj == null || prof > 6) return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length && i < 3; i++) achatar(obj[i], saida, caminho, prof + 1);
    return;
  }
  if (typeof obj === "object") {
    for (const k0 of Object.keys(obj)) {
      const k = chaveNorm(k0);
      if (!k) continue;
      achatar(obj[k0], saida, caminho ? `${caminho}.${k}` : k, prof + 1);
    }
    return;
  }
  if (typeof obj === "string" && !obj.trim()) return;
  if (!caminho) return;
  if (!(caminho in saida)) saida[caminho] = obj;
}
function acharCaso(d: Record<string, any>): string {
  const ks = Object.keys(d);
  for (const k of ks) {
    if (/(^|\.)(eta)?casenumber$/.test(k)) {
      const m = String(d[k]).match(RE_CASO);
      if (m) return m[0];
    }
  }
  for (const k of ks) {
    const v = d[k];
    if (typeof v === "string" && v.length < 60) {
      const m = v.match(RE_CASO);
      if (m) return m[0];
    }
  }
  return "";
}
function unificarFeeds(lotes: { nome: string; regs: Record<string, any>[] }[]) {
  const mapa = new Map<string, Reg>();
  const lista: Reg[] = [];
  let seq = 0;
  for (const lote of lotes) {
    for (const raw of lote.regs) {
      const d: Record<string, any> = {};
      achatar(raw, d, "", 0);
      const chaves = Object.keys(d);
      if (!chaves.length) continue;
      const caso = acharCaso(d);
      const chave = caso || `?${lote.nome}${seq++}`;
      const ex = mapa.get(chave);
      if (ex) {
        for (const k of chaves) if (!(k in ex.d)) ex.d[k] = d[k];
        if (!ex.o.includes(lote.nome)) ex.o.push(lote.nome);
      } else {
        const reg: Reg = { caso, o: [lote.nome], d };
        mapa.set(chave, reg);
        lista.push(reg);
      }
    }
  }
  const contagem: Record<string, number> = {};
  const porOrigem: Record<string, Record<string, number>> = {};
  for (const r of lista) {
    for (const k of Object.keys(r.d)) contagem[k] = (contagem[k] || 0) + 1;
    for (const nome of r.o) {
      const c = porOrigem[nome] || (porOrigem[nome] = {});
      for (const k of Object.keys(r.d)) c[k] = (c[k] || 0) + 1;
    }
  }
  return { registros: lista, contagem, porOrigem };
}

// ---------------------------------------------------------------- campos
type Def = { p: RegExp[]; ex?: RegExp };
// Só nomes de campo que dizem o que são. Nada de "adivinhar" por campo parecido.
const CAMPOS: Record<string, Def> = {
  caso: { p: [/^casenumber$/, /^etacasenumber$/, /casenumber$/, /^joborder(number|no|id)$/, /joborder(number|no|id)$/] },
  titulo: { p: [/^jobtitle$/, /jobtitle$/, /^positiontitle$/, /^jobname$/], ex: /(poc|contact|attorney|agent|preparer|signator|declarant)/ },
  classif: { p: [/^soctitle$/, /soctitle$/, /^onettitle$/] },
  dba: { p: [/^tradenamedba$/, /^tradename$/, /^dba$/, /tradenamedba$/], ex: /(prev|attorney|agent|preparer|lawfirm)/ },
  empregador: { p: [/^employername$/, /^employerbusinessname$/, /^employerlegalbusinessname$/, /^legalbusinessname$/, /^companyname$/, /^businessname$/, /employername$/, /employerbusinessname$/], ex: /(poc|contact|attorney|agent|preparer|lawfirm|prev)/ },
  cidadeLocal: { p: [/^worksitecity$/, /worksitecity$/, /^worklocationcity$/, /^joblocationcity$/, /^jobcity$/] },
  estadoLocal: { p: [/^worksitestate$/, /worksitestate$/, /^worklocationstate$/, /^joblocationstate$/, /^jobstate$/] },
  emailApply: { p: [/^emailtoapply$/, /emailtoapply$/, /^emailaddresstoapply$/, /applyemail$/, /applicantemail$/], ex: /(attorney|agent|preparer|lawfirm)/ },
  emailContato: { p: [/^employerpocemail$/, /employerpocemail$/, /pocemail$/], ex: /(attorney|agent|preparer|lawfirm)/ },
  telApply: { p: [/^phonetoapply$/, /phonetoapply$/] },
  siteApply: { p: [/^websitetoapply$/, /websitetoapply$/] },
  expSimNao: { p: [/^experiencerequired(yn)?$/, /experiencerequired(yn)?$/, /^workexperiencerequired$/] },
  expMeses: { p: [/^workexperiencemonths$/, /workexperiencemonths$/, /experiencemonths$/, /monthsofexperience/, /^experiencerequirednummonths$/] },
  reqTexto: { p: [/^additionaljobrequirements$/, /additionaljobrequirements$/, /^specialrequirements$/, /specialrequirements$/] },
  salario: { p: [/^wageoffer$/, /wageoffer$/, /^basicwageratefrom$/, /basicwageratefrom$/, /^wagefrom$/, /^hourlyrate$/] },
  salarioUnid: { p: [/^per$/, /^wageper$/, /^unitofpay$/, /^wageunit$/, /^payunit$/, /basicwagerateper$/, /^basicwageper$/] },
  horas: { p: [/^anticipatednumberofhours$/, /anticipatednumberofhours$/, /hoursperweek$/, /^weeklyhours$/] },
  // Só datas que significam "publicação". Datas de decisão/aprovação NÃO entram.
  dataPost: { p: [/^dateposted(onseasonaljobs)?$/, /dateposted/, /^postingdate$/, /^postdate$/] },
  dataInicio: { p: [/^requestedbegindate$/, /^employmentbegindate$/, /^begindate$/, /^startdate$/] },
};
const planoDe = (k: string) => k.replace(/\./g, "");
const folhaDe = (k: string) => k.slice(k.lastIndexOf(".") + 1);

function escolherChaves(chaves: string[], contagem: Record<string, number>, def: Def): string[] {
  const achadas: string[] = [];
  for (const rx of def.p) {
    const cands = chaves.filter((k) => {
      const plano = planoDe(k);
      if (def.ex && def.ex.test(plano)) return false;
      return rx.test(folhaDe(k)) || rx.test(plano);
    });
    cands.sort((a, b) => contagem[b] - contagem[a] || a.length - b.length);
    for (const k of cands) if (!achadas.includes(k)) achadas.push(k);
  }
  return achadas.slice(0, 4);
}
function detectarMapa(contagem: Record<string, number>): Record<string, string[]> {
  const chaves = Object.keys(contagem);
  const mapa: Record<string, string[]> = {};
  for (const campo of Object.keys(CAMPOS)) mapa[campo] = escolherChaves(chaves, contagem, CAMPOS[campo]);
  return mapa;
}

// Salário por hora SÓ quando a unidade é conhecida; sem unidade => null (não assume "hora").
function salarioPorHora(valor: number | null, unid: string, horas: number | null): number | null {
  if (valor == null || valor <= 0) return null;
  const u = norm(unid);
  if (!u) return null;
  if (/hour|hora|^hr/.test(u)) return valor;
  const h = horas && horas > 0 ? horas : null;
  if (/bi-?weekly|biweek|quinz/.test(u)) return h ? valor / (2 * h) : null;
  if (/week|seman/.test(u)) return h ? valor / h : null;
  if (/month|mes/.test(u)) return h ? valor / ((h * 52) / 12) : null;
  if (/year|ano|annual/.test(u)) return h ? valor / (h * 52) : null;
  return null;
}
const RE_EXP_TEXTO = /\b\d+\s*(?:months?|years?|mos?\.?)\b[^.;]{0,50}experience|experience[^.;]{0,50}\b\d+\s*(?:months?|years?)\b/i;

// ---------------------------------------------------------------- vaga final
type JobRow = {
  source: string;
  case_number: string;
  title: string | null;
  employer: string | null;
  city: string | null;
  state: string | null;
  job_type: "agricola" | "naoagricola" | null;
  classification: string | null;
  contact_email: string;
  email_source: "apply" | "contact";
  posted_at: string | null;
  start_date: string | null;
  phone: string | null;
  website: string | null;
  experience_required: boolean | null;
  wage_hour: number | null;
  search_text: string;
  last_seen_at: string;
};

// Classificação de experiência baseada SOMENTE nos dados desta vaga:
//  - meses > 0 -> exige; meses == 0 -> não exige;
//  - sem meses, flag S/N da própria vaga;
//  - texto de requisitos que cite experiência com prazo -> exige;
//  - caso contrário -> null (desconhecido; o filtro "sem experiência" NÃO a aceita).
function classificarExperiencia(meses: number | null, flag: boolean | null, requisitos: string): boolean | null {
  let exige: boolean | null = null;
  if (meses != null) exige = meses > 0;
  else if (flag !== null) exige = flag;
  if (exige !== true && RE_EXP_TEXTO.test(requisitos)) exige = true;
  return exige;
}

function montarVaga(reg: Reg, mapa: Record<string, string[]>, agora = new Date()): JobRow | null {
  const g = (campo: string): any => {
    for (const k of mapa[campo] || []) {
      const v = reg.d[k];
      if (v != null && v !== "") return v;
    }
    return undefined;
  };
  const caso = reg.caso || texto(g("caso"));
  if (!caso) return null; // sem número de caso não há como deduplicar com segurança
  let email = extrairEmail(g("emailApply"));
  let origem: "apply" | "contact" = "apply";
  if (!email) {
    email = extrairEmail(g("emailContato"));
    origem = "contact";
  }
  if (!email) return null;

  const titulo = texto(g("titulo"));
  const classif = texto(g("classif"));
  const nome = texto(g("empregador"));
  const dba = texto(g("dba"));
  const empresa = limparEmpresa(suavizarCaixa(dba.length > 1 ? dba : nome));
  const cidade = suavizarCaixa(g("cidadeLocal"));
  const estado = siglaOuTexto(g("estadoLocal"));

  const exige = classificarExperiencia(numero(g("expMeses")), simNao(g("expSimNao")), texto(g("reqTexto")));
  const salHora = salarioPorHora(numero(g("salario")), texto(g("salarioUnid")), numero(g("horas")));

  // Tipo vem só do prefixo do caso (H-300 agrícola, H-400 não agrícola).
  const tipo: "agricola" | "naoagricola" | null = /^H-3/.test(caso) ? "agricola" : /^H-4/.test(caso) ? "naoagricola" : null;

  const dp = parseData(g("dataPost"));
  const di = parseData(g("dataInicio"));
  return {
    source: "seasonaljobs",
    case_number: caso,
    title: titulo || null,
    employer: empresa || null,
    city: cidade || null,
    state: estado || null,
    job_type: tipo,
    classification: classif || null,
    contact_email: email,
    email_source: origem,
    posted_at: dp != null ? new Date(dp).toISOString() : null,
    start_date: di != null ? new Date(di).toISOString().slice(0, 10) : null,
    phone: texto(g("telApply")) || null,
    website: texto(g("siteApply")) || null,
    experience_required: exige,
    wage_hour: salHora != null ? Math.round(salHora * 100) / 100 : null,
    search_text: norm(`${titulo} ${classif}`),
    last_seen_at: agora.toISOString(),
  };
}

// ---------------------------------------------------------------- diagnóstico
type Cobertura = Record<string, Record<string, { chaves: string[]; registros: number }>>;
function coberturaPorFeed(mapa: Record<string, string[]>, porOrigem: Record<string, Record<string, number>>): Cobertura {
  const out: Cobertura = {};
  for (const feed of Object.keys(porOrigem)) {
    out[feed] = {};
    for (const campo of Object.keys(mapa)) {
      const chaves = mapa[campo];
      out[feed][campo] = { chaves, registros: chaves.reduce((m, k) => Math.max(m, porOrigem[feed][k] || 0), 0) };
    }
  }
  return out;
}
// Campos sem os quais o feed não rende nada: se o mapeamento não os achar, o feed é "suspeito".
function avisosDeMapeamento(cob: Cobertura, totais: Record<string, number>): string[] {
  const av: string[] = [];
  for (const feed of Object.keys(cob)) {
    if (!totais[feed]) continue;
    const c = cob[feed];
    if (!c.caso?.registros) av.push(`${feed}: nenhum campo de número de caso foi reconhecido`);
    if (!c.emailApply?.registros && !c.emailContato?.registros) av.push(`${feed}: nenhum campo de e-mail foi reconhecido`);
    if (!c.titulo?.registros) av.push(`${feed}: nenhum campo de título foi reconhecido`);
  }
  return av;
}

type FeedResult = {
  rows: JobRow[];
  totalRegistros: number;
  porFeed: Record<string, number>;
  feedsComFalha: { feed: string; erro: string }[];
  feedsOk: string[];
  semEmailOuCaso: number;
  cobertura: Cobertura;
  mapa: Record<string, string[]>;
  avisos: string[];
};

// Download em PARALELO (rede); interpretação em SEQUÊNCIA (memória). Um feed que
// falha não derruba os outros, mas o resultado informa a falha (nunca "sucesso total").
async function buscarVagasSeasonalJobs(
  baixar: (nome: string) => Promise<{ bytes: Uint8Array; dia: string }> = baixarFeed,
): Promise<FeedResult> {
  const resultados = await Promise.allSettled(FEEDS.map((nome) => baixar(nome)));
  const lotes: { nome: string; regs: Record<string, any>[] }[] = [];
  const feedsComFalha: { feed: string; erro: string }[] = [];
  const porFeed: Record<string, number> = {};
  for (let i = 0; i < FEEDS.length; i++) {
    const nome = FEEDS[i];
    const r = resultados[i];
    if (r.status === "rejected") {
      feedsComFalha.push({ feed: nome, erro: (r.reason as Error)?.message || String(r.reason) });
      continue;
    }
    try {
      const regs = await registrosDeBytes(r.value.bytes);
      if (!regs.length) throw new Error("feed sem registros");
      lotes.push({ nome, regs });
      porFeed[nome] = regs.length;
    } catch (e: any) {
      feedsComFalha.push({ feed: nome, erro: `leitura: ${e?.message || String(e)}` });
    }
  }
  if (!lotes.length) throw new Error("Nenhum feed utilizável. " + feedsComFalha.map((f) => `${f.feed}: ${f.erro}`).join(" | "));

  const uni = unificarFeeds(lotes);
  lotes.forEach((l) => (l.regs = []));
  const mapa = detectarMapa(uni.contagem);
  const cobertura = coberturaPorFeed(mapa, uni.porOrigem);
  const avisos = avisosDeMapeamento(cobertura, porFeed);
  const rows: JobRow[] = [];
  const vistos = new Set<string>();
  let semEmailOuCaso = 0;
  for (const r of uni.registros) {
    const v = montarVaga(r, mapa);
    if (!v) {
      semEmailOuCaso++;
      continue;
    }
    if (vistos.has(v.case_number)) continue;
    vistos.add(v.case_number);
    rows.push(v);
  }
  return { rows, totalRegistros: uni.registros.length, porFeed, feedsComFalha, feedsOk: Object.keys(porFeed), semEmailOuCaso, cobertura, mapa, avisos };
}

// ====================================================== ingest
const mascarar = (e: string) => e.replace(/^(.).*(@.*)$/, "$1***$2");

type Opcoes = { dry?: boolean; feed?: FeedResult };

// Ingestão global (uma vez para todos): baixa os feeds em paralelo, grava em
// "jobs" e enfileira para quem está com a automação ativa.
//  - ok=true SOMENTE se todos os feeds, todas as gravações e a fila deram certo;
//  - status="partial" quando algo falhou mas parte dos dados foi gravada;
//  - dry=true não grava nada: devolve cobertura de campos e amostras mascaradas,
//    para validar o mapeamento com os feeds reais antes da primeira execução.
async function executarIngestao(opc: Opcoes = {}) {
  const t0 = Date.now();
  const orcamentoMs = Number(process.env.INGEST_BUDGET_MS) > 0 ? Number(process.env.INGEST_BUDGET_MS) : 240_000;
  const feed = opc.feed ?? (await buscarVagasSeasonalJobs());

  const base = {
    feedsOk: feed.feedsOk,
    feedsComFalha: feed.feedsComFalha,
    avisosDeMapeamento: feed.avisos,
    registrosNosFeeds: feed.totalRegistros,
    porFeed: feed.porFeed,
    semEmailOuCaso: feed.semEmailOuCaso,
    vagasComEmail: feed.rows.length,
  };

  if (opc.dry) {
    return {
      ok: feed.feedsComFalha.length === 0 && feed.avisos.length === 0,
      status: feed.feedsComFalha.length || feed.avisos.length ? "partial" : "ok",
      dry: true,
      ...base,
      mapa: feed.mapa,
      cobertura: feed.cobertura,
      amostra: feed.rows.slice(0, 3).map((r) => ({ ...r, contact_email: mascarar(r.contact_email) })),
      ms: Date.now() - t0,
    };
  }

  const db = supabaseAdmin();
  const TAM = 500;
  let gravadas = 0;
  let naoGravadas = 0;
  let truncado = false;
  const falhas: string[] = [];
  for (let i = 0; i < feed.rows.length; i += TAM) {
    if (Date.now() - t0 > orcamentoMs) {
      truncado = true;
      naoGravadas += feed.rows.length - i;
      break;
    }
    const lote = feed.rows.slice(i, i + TAM);
    const { error } = await db.from("jobs").upsert(lote, { onConflict: "source,case_number" });
    if (error) {
      falhas.push(error.message);
      naoGravadas += lote.length;
    } else gravadas += lote.length;
  }

  let enfileiradas = 0;
  let erroFila: string | null = null;
  const { data, error } = await db.rpc("enqueue_for_active_users");
  if (error) erroFila = error.message;
  else enfileiradas = Number(data) || 0;

  const completo = feed.feedsComFalha.length === 0 && feed.avisos.length === 0 && falhas.length === 0 && !truncado && !erroFila;
  return {
    ok: completo,
    status: completo ? "ok" : gravadas > 0 ? "partial" : "failed",
    dry: false,
    ...base,
    gravadas,
    naoGravadas,
    truncadoPorTempo: truncado,
    enfileiradas,
    falhasDeGravacao: falhas.slice(0, 3),
    erroFila,
    ms: Date.now() - t0,
  };
}

// ====================================================== template
// Modelo de e-mail (mesmas variáveis do MSMailer.js).
const MODELO_ASSUNTO = "Application for {{cargo}} - {{meu_nome}}";
const MODELO_CORPO = [
  "Dear Hiring Manager at {{empresa}},",
  "",
  "I am writing to apply for the {{cargo}} position in {{local}} (job order {{caso}}), which I found on SeasonalJobs.dol.gov.",
  "",
  "My CV is attached for your review. I would be glad to provide any additional information or documents you may need.",
  "",
  "Thank you for your time and consideration.",
  "",
  "Sincerely,",
  "{{meu_nome}}",
  "{{meu_email}}",
].join("\n");

function renderizar(modelo: string, vars: Record<string, string>): string {
  return String(modelo ?? "").replace(/\{\{\s*([A-Za-z_]+)\s*\}\}/g, (m, nome: string) => {
    const k = nome.toLowerCase();
    return Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k] ?? "") : m;
  });
}

function limparCabecalho(s: string): string {
  // eslint-disable-next-line no-control-regex
  return String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

function suavizar(s: string): string {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  if (t.length > 3 && t === t.toUpperCase() && /[A-Z]/.test(t)) {
    return t.toLowerCase().replace(/[a-z0-9']+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1));
  }
  return t;
}

function varsDaVaga(
  job: { title?: string | null; classification?: string | null; employer?: string | null; city?: string | null; state?: string | null; case_number?: string | null },
  nome: string,
  email: string,
): Record<string, string> {
  const local = [job.city, job.state].filter(Boolean).join(", ") || "your area";
  return {
    empresa: job.employer || "your company",
    cargo: suavizar(job.title || "") || suavizar(job.classification || "") || "seasonal",
    cidade: job.city || "your area",
    estado: job.state || "",
    caso: job.case_number || "",
    local,
    meu_nome: nome,
    meu_email: email,
  };
}

// ====================================================== mime
// Monta a mensagem RFC 822 (texto + PDF) e converte para base64url (API do Gmail).

// Message-ID exclusivo por candidatura: base da verificação de envios incertos.
const messageIdDe = (applicationId: string) => `jh.${applicationId}@jobhunter-auto.vercel.app`;

function nomeAnexoSeguro(nome?: string | null): string {
  let n = String(nome || "CV.pdf").replace(/[^A-Za-z0-9._ \-]/g, "_").trim();
  if (!/\.pdf$/i.test(n)) n += ".pdf";
  return n;
}
function b64(s: string): string {
  return Buffer.from(s, "utf8").toString("base64");
}
// RFC 2047 sem cortar caracteres multibyte.
function codificarCabecalho(txt: string): string {
  const t = limparCabecalho(txt);
  if (/^[\x20-\x7e]*$/.test(t)) return t;
  const partes: string[] = [];
  let atual = "";
  let bytes = 0;
  for (const ch of Array.from(t)) {
    const nb = Buffer.byteLength(ch, "utf8");
    if (bytes + nb > 45) {
      partes.push(atual);
      atual = "";
      bytes = 0;
    }
    atual += ch;
    bytes += nb;
  }
  if (atual) partes.push(atual);
  return partes.map((p) => `=?UTF-8?B?${b64(p)}?=`).join("\r\n ");
}
function formatarEndereco(nome: string, email: string): string {
  const n = limparCabecalho(nome);
  if (!n) return email;
  if (/^[\x20-\x7e]*$/.test(n)) return `"${n.replace(/(["\\])/g, "\\$1")}" <${email}>`;
  return `${codificarCabecalho(n)} <${email}>`;
}
// Quoted-printable (RFC 2045), linhas <= 76 caracteres, UTF-8.
function qp(txt: string): string {
  const saida: string[] = [];
  for (const linha of String(txt ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const bytes = Buffer.from(linha, "utf8");
    let atual = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      const ultimo = i === bytes.length - 1;
      const tok =
        (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && !ultimo)
          ? String.fromCharCode(b)
          : "=" + (b < 16 ? "0" : "") + b.toString(16).toUpperCase();
      if (atual.length + tok.length > 75) {
        saida.push(atual + "=");
        atual = "";
      }
      atual += tok;
    }
    saida.push(atual);
  }
  return saida.join("\r\n");
}
const quebrar76 = (s: string) => (s.match(/.{1,76}/g) || []).join("\r\n");

type EmailParts = {
  de: string;
  nomeDe: string;
  para: string;
  assunto: string;
  corpo: string;
  messageId: string; // sem < >
  anexo?: { nome: string; dados: Buffer };
};

function montarRaw(p: EmailParts): string {
  const limite = "=_JH_" + Math.random().toString(16).slice(2) + Date.now().toString(16);
  const cab = [
    "From: " + formatarEndereco(p.nomeDe, p.de),
    "To: " + p.para,
    "Subject: " + codificarCabecalho(p.assunto),
    "Date: " + new Date().toUTCString(),
    `Message-ID: <${p.messageId}>`,
    "MIME-Version: 1.0",
  ];
  let corpo: string;
  if (p.anexo) {
    cab.push(`Content-Type: multipart/mixed; boundary="${limite}"`);
    corpo = [
      "--" + limite,
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      qp(p.corpo),
      "--" + limite,
      `Content-Type: application/pdf; name="${p.anexo.nome}"`,
      `Content-Disposition: attachment; filename="${p.anexo.nome}"`,
      "Content-Transfer-Encoding: base64",
      "",
      quebrar76(p.anexo.dados.toString("base64")),
      "--" + limite + "--",
      "",
    ].join("\r\n");
  } else {
    cab.push('Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: quoted-printable");
    corpo = qp(p.corpo) + "\r\n";
  }
  return Buffer.from(cab.join("\r\n") + "\r\n\r\n" + corpo, "utf8").toString("base64url");
}

// ====================================================== google-id-token
// Validação do id_token do Google (OpenID Connect) sem dependências:
// assinatura RS256 (JWKS do Google), emissor, audiência, validade e nonce.

const URL_JWKS = "https://www.googleapis.com/oauth2/v3/certs";
const EMISSORES = new Set(["https://accounts.google.com", "accounts.google.com"]);
const TOLERANCIA_S = 120;

let cache: { keys: any[]; ate: number } | null = null;

async function chaves(forcar = false): Promise<any[]> {
  if (!forcar && cache && cache.ate > Date.now()) return cache.keys;
  const res = await fetch(URL_JWKS, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`JWKS do Google indisponível (${res.status})`);
  const json: any = await res.json();
  if (!Array.isArray(json?.keys) || !json.keys.length) throw new Error("JWKS do Google inválido");
  cache = { keys: json.keys, ate: Date.now() + 60 * 60_000 };
  return cache.keys;
}
function _limparCacheJwks() {
  cache = null;
}

type IdentidadeGoogle = { sub: string; email: string };

async function validarIdTokenGoogle(
  idToken: string | undefined,
  opc: { audiencia: string; nonce: string; agora?: number },
): Promise<IdentidadeGoogle> {
  const partes = String(idToken || "").split(".");
  if (partes.length !== 3) throw new Error("id_token malformado");
  const [h64, p64, s64] = partes;
  let header: any, p: any;
  try {
    header = JSON.parse(Buffer.from(h64, "base64url").toString("utf8"));
    p = JSON.parse(Buffer.from(p64, "base64url").toString("utf8"));
  } catch {
    throw new Error("id_token ilegível");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("algoritmo do id_token não aceito");

  let jwk = (await chaves()).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await chaves(true)).find((k) => k.kid === header.kid); // rotação de chaves
  if (!jwk) throw new Error("chave de assinatura desconhecida");

  const ok = verificarAssinatura(
    "RSA-SHA256",
    Buffer.from(`${h64}.${p64}`),
    createPublicKey({ key: jwk, format: "jwk" }),
    Buffer.from(s64, "base64url"),
  );
  if (!ok) throw new Error("assinatura do id_token inválida");

  const agora = Math.floor((opc.agora ?? Date.now()) / 1000);
  if (!EMISSORES.has(p.iss)) throw new Error("emissor do id_token inválido");
  const aud = Array.isArray(p.aud) ? p.aud : [p.aud];
  if (!aud.includes(opc.audiencia)) throw new Error("audiência do id_token inválida");
  if (typeof p.exp !== "number" || p.exp + TOLERANCIA_S < agora) throw new Error("id_token expirado");
  if (typeof p.iat !== "number" || p.iat - TOLERANCIA_S > agora) throw new Error("id_token emitido no futuro");
  if (!opc.nonce || p.nonce !== opc.nonce) throw new Error("nonce do id_token não confere");
  if (typeof p.sub !== "string" || !p.sub) throw new Error("id_token sem sub");
  if (typeof p.email !== "string" || !p.email.includes("@")) throw new Error("id_token sem e-mail");
  if (p.email_verified !== true) throw new Error("e-mail do Google não verificado");
  return { sub: p.sub, email: p.email.toLowerCase() };
}

// ====================================================== auth
function seguro(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// n8n -> Next.js: segredo compartilhado no cabeçalho x-internal-secret.
function exigirInterno(req: Request): NextResponse | null {
  const esperado = process.env.INTERNAL_API_SECRET;
  if (!esperado || esperado.length < 24) {
    return NextResponse.json({ error: "INTERNAL_API_SECRET não configurado" }, { status: 500 });
  }
  const recebido = req.headers.get("x-internal-secret") || "";
  if (!seguro(recebido, esperado)) return NextResponse.json({ error: "não autorizado" }, { status: 401 });
  return null;
}

// Navegador -> Next.js: "Authorization: Bearer <access_token do Supabase>".
async function usuarioDaRequisicao(req: Request): Promise<{ id: string; email: string } | null> {
  const h = req.headers.get("authorization") || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const { data, error } = await supabaseAdmin().auth.getUser(m[1]);
  if (error || !data.user) return null;
  return { id: data.user.id, email: data.user.email || "" };
}

// Estado assinado do OAuth (impede forjar o callback para outro usuário).
function chaveEstado(): string {
  const s = process.env.INTERNAL_API_SECRET;
  if (!s) throw new Error("INTERNAL_API_SECRET não configurado");
  return "oauth-state:" + s;
}
function assinarEstado(userId: string): { estado: string; nonce: string } {
  const nonce = randomBytes(16).toString("hex");
  const corpo = Buffer.from(JSON.stringify({ u: userId, e: Date.now() + 10 * 60_000, n: nonce })).toString("base64url");
  const mac = createHmac("sha256", chaveEstado()).update(corpo).digest("base64url");
  return { estado: `${corpo}.${mac}`, nonce };
}
function verificarEstado(estado: string): { userId: string; nonce: string } | null {
  const [corpo, mac] = String(estado || "").split(".");
  if (!corpo || !mac) return null;
  const esperado = createHmac("sha256", chaveEstado()).update(corpo).digest("base64url");
  if (!seguro(mac, esperado)) return null;
  try {
    const o = JSON.parse(Buffer.from(corpo, "base64url").toString("utf8"));
    if (typeof o.u !== "string" || typeof o.n !== "string" || !(o.e > Date.now())) return null;
    return { userId: o.u, nonce: o.n };
  } catch {
    return null;
  }
}

function urlApp(): string {
  return (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || "https://jobhunter-auto.vercel.app").replace(/\/$/, "");
}

// ====================================================== gmail
const URL_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const URL_TOKEN = "https://oauth2.googleapis.com/token";
const URL_REVOGAR = "https://oauth2.googleapis.com/revoke";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";

type TipoErro = "rede" | "sem_confirmacao" | "token" | "limite" | "config" | "escopo" | "proibido" | "temporario" | "invalido" | "auth";
class GmailErro extends Error {
  tipo: TipoErro;
  status: number;
  constructor(msg: string, tipo: TipoErro, status = 0) {
    super(msg);
    this.tipo = tipo;
    this.status = status;
  }
}

function redirectUri(): string {
  return process.env.GOOGLE_REDIRECT_URI || `${urlApp()}/api/jobhunter/gmail/callback`;
}
function credenciais() {
  const id = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  if (!id || !secret) throw new Error("Faltam GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET");
  return { id, secret };
}
// Mínimo necessário: enviar. "gmail.readonly" só entra se GMAIL_VERIFY_SCOPE=1
// (permite verificar a pasta Enviados nos envios de resultado incerto).
const ESCOPO_ENVIO = "https://www.googleapis.com/auth/gmail.send";
const ESCOPO_LEITURA = "https://www.googleapis.com/auth/gmail.readonly";
const ESCOPO_EMAIL = "https://www.googleapis.com/auth/userinfo.email";

// Mínimo necessário: enviar. "gmail.readonly" só entra se GMAIL_VERIFY_SCOPE=1
// (permite verificar a pasta Enviados nos envios de resultado incerto).
function escopos(): string[] {
  const l = [ESCOPO_ENVIO, "openid", "email"];
  if (process.env.GMAIL_VERIFY_SCOPE === "1") l.push(ESCOPO_LEITURA);
  return l;
}
// Escopos que DEVEM ter sido concedidos (o Google permite desmarcar na tela).
// Comparação item a item, nunca por substring. "email" também volta como userinfo.email.
function escoposFaltando(concedidos: string | undefined): string[] {
  const set = new Set(String(concedidos || "").split(/\s+/).filter(Boolean));
  const falta: string[] = [];
  for (const e of escopos()) {
    const ok = e === "email" ? set.has("email") || set.has(ESCOPO_EMAIL) : set.has(e);
    if (!ok) falta.push(e);
  }
  return falta;
}
function urlAutorizacao(estado: string, nonce: string): string {
  const { id } = credenciais();
  const p = new URLSearchParams({
    client_id: id,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: escopos().join(" "),
    access_type: "offline",
    prompt: "consent",
    state: estado,
    nonce,
  });
  return `${URL_AUTH}?${p.toString()}`;
}
function clientIdGoogle(): string {
  return credenciais().id;
}

async function postForm(url: string, params: Record<string, string>): Promise<{ status: number; json: any }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e: any) {
    throw new GmailErro("Falha de rede: " + (e?.message || e), "rede");
  }
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function trocarCodigo(code: string) {
  const { id, secret } = credenciais();
  const r = await postForm(URL_TOKEN, { code, client_id: id, client_secret: secret, redirect_uri: redirectUri(), grant_type: "authorization_code" });
  if (r.status !== 200 || !r.json?.access_token) {
    throw new GmailErro(r.json?.error_description || r.json?.error || `Troca de código falhou (${r.status})`, "auth", r.status);
  }
  return r.json as { access_token: string; refresh_token?: string; scope?: string; id_token?: string };
}

// Access token novo a partir do refresh token guardado no Vault.
async function accessTokenDoUsuario(userId: string): Promise<string> {
  const { data: refresh, error } = await supabaseAdmin().rpc("get_gmail_token", { p_user_id: userId });
  if (error) throw new GmailErro("Erro ao ler o token: " + error.message, "temporario");
  if (!refresh) throw new GmailErro("Conta Gmail não conectada", "auth");
  const { id, secret } = credenciais();
  const r = await postForm(URL_TOKEN, { client_id: id, client_secret: secret, refresh_token: String(refresh), grant_type: "refresh_token" });
  if (r.status === 200 && r.json?.access_token) return r.json.access_token as string;
  const motivo = String(r.json?.error || "");
  if (motivo === "invalid_grant" || motivo === "invalid_client" || r.status === 400 || r.status === 401) {
    throw new GmailErro(r.json?.error_description || "O Google recusou a autorização. Reconecte a conta.", "auth", r.status);
  }
  throw new GmailErro(r.json?.error_description || `Erro ao renovar token (${r.status})`, "temporario", r.status);
}

async function revogarToken(userId: string): Promise<void> {
  try {
    const { data: refresh } = await supabaseAdmin().rpc("get_gmail_token", { p_user_id: userId });
    if (refresh) await postForm(URL_REVOGAR, { token: String(refresh) });
  } catch {
    /* melhor esforço */
  }
}

function classificar(status: number, json: any, txt: string): GmailErro {
  const er = json?.error || {};
  const msg: string = er.message || (typeof er === "string" ? er : "") || String(txt || "").slice(0, 160);
  const razao: string = er.errors?.[0]?.reason || er.status || "";
  const alvo = `${razao} ${msg}`.toLowerCase();
  if (status === 401) return new GmailErro(msg || "Token expirado", "token", status);
  if (status === 429 || /ratelimit|quota|limit exceeded|dailylimit|sending limit/.test(alvo))
    return new GmailErro(msg || "Limite de envio do Gmail atingido", "limite", status);
  if (status === 403 && /accessnotconfigured|service_disabled|has not been used|api has not/.test(alvo))
    return new GmailErro("A API do Gmail não está ativada no projeto do Google Cloud.", "config", status);
  if (status === 403 && /insufficient|scope/.test(alvo))
    return new GmailErro("Permissão insuficiente: reconecte a conta permitindo o envio de e-mails.", "escopo", status);
  if (status === 403) return new GmailErro(msg || "Acesso negado pelo Google", "proibido", status);
  if (status >= 500) return new GmailErro(msg || `Erro do servidor (${status})`, "temporario", status);
  return new GmailErro(msg || `Erro HTTP ${status}`, "invalido", status);
}

async function enviarGmail(accessToken: string, raw: string): Promise<{ id: string; threadId: string }> {
  let res: Response;
  try {
    res = await fetch(`${API}/messages/send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (e: any) {
    // A mensagem pode ter saído: o chamador trata como "incerto".
    throw new GmailErro("Falha de rede: " + (e?.message || e), "rede");
  }
  const txt = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(txt);
  } catch {
    json = null;
  }
  if (res.ok) {
    // Sucesso só com ID de mensagem válido. 2xx sem ID NÃO é confirmação.
    const id = typeof json?.id === "string" ? json.id.trim() : "";
    if (!id) throw new GmailErro("O Gmail respondeu sem o ID da mensagem; envio não confirmado.", "sem_confirmacao", res.status);
    return { id, threadId: typeof json?.threadId === "string" ? json.threadId : "" };
  }
  throw classificar(res.status, json, txt);
}

async function getJson(url: string, accessToken: string): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000) });
  } catch (e: any) {
    throw new GmailErro("Falha de rede: " + (e?.message || e), "rede");
  }
  const txt = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(txt);
  } catch {
    json = null;
  }
  if (!res.ok) throw classificar(res.status, json, txt);
  return json;
}

// Identifica o envio SOMENTE pelo Message-ID exclusivo (jh.<id>@...): busca e
// depois confere, na própria mensagem, o cabeçalho Message-ID e o rótulo SENT.
// Retorna o ID do Gmail, ou null se não achou (isso NÃO prova que não foi enviado).
// Exige o escopo gmail.readonly (GMAIL_VERIFY_SCOPE=1).
async function buscarEnviadoPorMessageId(accessToken: string, messageId: string): Promise<string | null> {
  const lista = await getJson(`${API}/messages?maxResults=3&q=${encodeURIComponent(`rfc822msgid:${messageId}`)}`, accessToken);
  for (const m of lista?.messages ?? []) {
    if (typeof m?.id !== "string") continue;
    const msg = await getJson(`${API}/messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=Message-ID`, accessToken);
    const hdr = (msg?.payload?.headers ?? []).find((h: any) => String(h?.name).toLowerCase() === "message-id");
    const valor = String(hdr?.value || "").replace(/^<|>$/g, "").trim().toLowerCase();
    const enviado = Array.isArray(msg?.labelIds) && msg.labelIds.includes("SENT");
    if (valor === messageId.toLowerCase() && enviado) return m.id;
  }
  return null;
}

// ====================================================== n8n: ingest
// Corpo opcional: {"dry": true} => não grava, só devolve cobertura de campos e amostras mascaradas.
// Resposta: sempre JSON com "ok" e "status" (ok | partial | failed). HTTP 200 mesmo em "partial",
// para o n8n (nó "Conferir resultado") decidir; 502 só se nenhum feed pôde ser lido.
async function ingerir(req: Request) {
  const body = await req.json().catch(() => ({}));
  try {
    return NextResponse.json(await executarIngestao({ dry: body?.dry === true }));
  } catch (e) {
    return NextResponse.json({ ok: false, status: "failed", error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}

// ====================================================== n8n: tick
// Chamada pelo n8n a cada minuto: varre reservas travadas e RESERVA (de forma
// atômica, respeitando a cota e a prioridade do plano) os próximos envios.
async function reservar(req: Request) {
  const body = await req.json().catch(() => ({}));
  const limit = Math.min(Math.max(parseInt(body?.limit ?? 10, 10) || 10, 1), 50);
  const perUser = Math.min(Math.max(parseInt(body?.perUser ?? 3, 10) || 3, 1), 20);
  const db = supabaseAdmin();
  const { error: errSweep } = await db.rpc("sweep_stale_reservations", { p_minutes: 15 });
  if (errSweep) return NextResponse.json({ ok: false, error: "sweep: " + errSweep.message }, { status: 500 });
  const { data, error } = await db.rpc("claim_next_applications", { p_limit: limit, p_per_user: perUser });
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  const apps = (data ?? []) as { id: string; user_id: string }[];
  return NextResponse.json({ ok: true, count: apps.length, applications: apps.map((a) => ({ id: a.id, user_id: a.user_id })) });
}

// ====================================================== n8n: send
const UUID_APP = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Envia UMA candidatura já reservada pela fila.
// Ordem de segurança:
//   1) tudo que pode falhar SEM efeito (dados, PDF, token) acontece antes;
//   2) begin_send(): trava atômica no banco (só UMA requisição passa; também
//      respeita pausa/plano/Gmail) imediatamente antes de chamar o Gmail;
//   3) só então chama o Gmail; "enviado" só com ID de mensagem confirmado.
async function enviar(req: Request) {
  const body = await req.json().catch(() => ({}));
  const id = String(body?.application_id || "");
  if (!UUID_APP.test(id)) return NextResponse.json({ ok: false, error: "application_id inválido" }, { status: 400 });

  const db = supabaseAdmin();
  const { data: app, error: errApp } = await db.from("applications").select("*").eq("id", id).maybeSingle();
  if (errApp) return NextResponse.json({ ok: false, error: errApp.message }, { status: 500 });
  if (!app) return NextResponse.json({ ok: false, error: "não encontrada" }, { status: 404 });
  if (app.status !== "reserved") return NextResponse.json({ ok: true, skipped: true, status: app.status });

  const atualizarRun = async () => {
    if (app.run_id) await db.rpc("refresh_run", { p_run: app.run_id });
  };
  // Toda escrita de estado confere o erro da RPC: se falhar, responde 500 (a reserva
  // expira sozinha e nunca fica "enviada" sem registro).
  const falhar = async (msg: string, retentar: boolean) => {
    const { data, error } = await db.rpc("mark_application_failed", { p_application_id: id, p_error: msg, p_retryable: retentar });
    if (error) return NextResponse.json({ ok: false, error: "não consegui registrar a falha: " + error.message }, { status: 500 });
    await atualizarRun().catch(() => {});
    return NextResponse.json({ ok: false, status: data, error: msg });
  };
  const incerto = async (msg: string) => {
    const { data, error } = await db.rpc("mark_application_uncertain", { p_application_id: id, p_error: msg });
    if (error || data !== true) {
      return NextResponse.json({ ok: false, error: "não consegui registrar o envio incerto: " + (error?.message || "estado mudou") }, { status: 500 });
    }
    await atualizarRun().catch(() => {});
    return NextResponse.json({ ok: false, status: "uncertain", error: msg });
  };
  const conexaoQuebrada = async (status: "revoked" | "error", msg: string) => {
    const { error } = await db.from("gmail_connections").update({ status, last_error: msg.slice(0, 300) }).eq("user_id", app.user_id);
    if (error) return NextResponse.json({ ok: false, error: "não consegui marcar a conexão: " + error.message }, { status: 500 });
    return falhar(msg, true);
  };

  try {
    const [rj, rs, rc, rv] = await Promise.all([
      db.from("jobs").select("*").eq("id", app.job_id).maybeSingle(),
      db.from("automation_settings").select("*").eq("user_id", app.user_id).maybeSingle(),
      db.from("gmail_connections").select("gmail_address,status").eq("user_id", app.user_id).maybeSingle(),
      db.from("resumes").select("file_url").eq("user_id", app.user_id).order("uploaded_at", { ascending: false }).limit(1),
    ]);
    const erroLeitura = rj.error || rs.error || rc.error || rv.error;
    if (erroLeitura) return NextResponse.json({ ok: false, error: erroLeitura.message }, { status: 500 });
    const job = rj.data, st = rs.data, conn = rc.data, cvs = rv.data;

    if (!job) return falhar("vaga inexistente", false);
    if (!st) return falhar("preferências do usuário inexistentes", false);
    if (!st.is_active) return await soltar(db, id, app.run_id, "automação pausada");
    if (!conn || conn.status !== "connected") return await soltar(db, id, app.run_id, "Gmail não conectado");
    const para = String(app.to_email || "").toLowerCase();
    if (!emailValido(para)) return falhar("e-mail de destino inválido", false);
    const caminhoCv = cvs?.[0]?.file_url;
    if (!caminhoCv) return falhar("currículo não encontrado", true);

    const { data: arq, error: errCv } = await db.storage.from("resumes").download(caminhoCv);
    if (errCv || !arq) return falhar("não consegui baixar o currículo: " + (errCv?.message || "vazio"), true);
    const pdf = Buffer.from(await arq.arrayBuffer());
    if (pdf.length < 100 || pdf.subarray(0, 4).toString("latin1") !== "%PDF") return falhar("o currículo não é um PDF válido", false);

    const nome = String(st.sender_name || "").trim();
    const vars = varsDaVaga(job, nome, conn.gmail_address);
    const assunto = limparCabecalho(renderizar(String(st.email_subject || "").trim() || MODELO_ASSUNTO, vars));
    const corpo = renderizar(String(st.email_body || "").trim() || MODELO_CORPO, vars);
    const raw = montarRaw({
      de: conn.gmail_address,
      nomeDe: nome,
      para,
      assunto,
      corpo,
      messageId: messageIdDe(id),
      anexo: { nome: nomeAnexoSeguro(`CV ${nome}.pdf`), dados: pdf },
    });

    let token: string;
    try {
      token = await accessTokenDoUsuario(app.user_id);
    } catch (e) {
      const ge = e as GmailErro;
      if (ge.tipo === "auth") return conexaoQuebrada("revoked", ge.message);
      return falhar(ge.message, true);
    }

    // ---- TRAVA ATÔMICA: só uma requisição segue daqui; respeita pausa/plano/Gmail.
    const { data: trava, error: errTrava } = await db.rpc("begin_send", { p_application_id: id });
    if (errTrava) return NextResponse.json({ ok: false, error: "begin_send falhou: " + errTrava.message }, { status: 500 });
    if (trava === "released") {
      await atualizarRun().catch(() => {});
      return NextResponse.json({ ok: true, skipped: true, status: "queued", reason: "automação pausada ou conexão inativa" });
    }
    if (trava !== "ok") return NextResponse.json({ ok: true, skipped: true, status: trava }); // already_started | not_reserved | not_found

    // ---- Daqui em diante o Gmail pode ter recebido a mensagem.
    let envio: { id: string };
    try {
      envio = await enviarGmail(token, raw);
    } catch (e) {
      const ge = e as GmailErro;
      switch (ge.tipo) {
        case "rede":
        case "temporario":
        case "sem_confirmacao":
          return incerto(ge.message); // pode ter saído: nunca reenvia sozinho
        case "limite":
          return falhar(ge.message, true);
        case "token":
          return conexaoQuebrada("revoked", "O Google recusou a autorização. Reconecte a conta.");
        case "config":
        case "escopo":
        case "proibido":
          return conexaoQuebrada("error", ge.message);
        default:
          return falhar(ge.message, false); // ex.: destinatário rejeitado
      }
    }

    // Enviado (ID confirmado). Registra com novas tentativas e CONFERE o retorno.
    let ultimoErro = "";
    for (let t = 0; t < 4; t++) {
      const { data, error } = await db.rpc("mark_application_sent", { p_application_id: id, p_message_id: envio.id });
      if (!error && data === true) {
        await atualizarRun().catch(() => {});
        return NextResponse.json({ ok: true, status: "sent", message_id: envio.id });
      }
      ultimoErro = error?.message || "estado mudou durante o registro";
      if (t < 3) await pausa(400 * (t + 1));
    }
    // Não deu para registrar: marca incerto (com o ID no texto) para o verificador/usuário.
    await db.rpc("mark_application_uncertain", {
      p_application_id: id,
      p_error: `enviado (gmail id ${envio.id}) mas o registro falhou: ${ultimoErro}`,
    });
    return NextResponse.json({ ok: false, status: "sent_unrecorded", gmail_id: envio.id, error: ultimoErro }, { status: 500 });
  } catch (e) {
    // Erro inesperado: ou foi antes do Gmail (a reserva expira e volta à fila) ou depois
    // (a reserva expira como "incerto"). Em nenhum caso vira "enviado" sem confirmação.
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

// Pausa/conexão inativa ANTES de iniciar o envio: não faz nada com o Gmail e não altera o banco.
// A reserva volta à fila pelo stop_run (ao pausar) ou pelo sweep (reserva expirada sem envio iniciado).
async function soltar(db: any, id: string, runId: string | null, motivo: string) {
  // Libera a reserva sem consumir tentativas: nenhuma chamada ao Gmail foi iniciada.
  const { data, error } = await db.rpc("release_application", {
    p_application_id: id,
    p_reason: motivo,
  });
  if (error || data !== true) {
    return NextResponse.json(
      { ok: false, error: "Não foi possível liberar a candidatura: " + (error?.message || "estado alterado") },
      { status: 500 },
    );
  }
  if (runId) {
    const { error: runError } = await db.rpc("refresh_run", { p_run: runId });
    if (runError) console.error("refresh_run após liberar candidatura:", runError);
  }
  return NextResponse.json({ ok: true, skipped: true, status: "queued", reason: motivo });
}

// ====================================================== n8n: verify
// Verifica envios "incertos" na pasta Enviados, SOMENTE pelo Message-ID exclusivo
// (e conferindo cabeçalho + rótulo SENT na própria mensagem). Exige gmail.readonly
// (GMAIL_VERIFY_SCOPE=1).
//  - Achou  -> resolve como ENVIADO (com o ID do Gmail), conferindo o retorno da RPC.
//  - Não achou -> NÃO altera nada: uma busca negativa não prova que não foi enviado.
//    O envio continua "incerto" (nunca é reenviado sozinho); só o usuário decide.
async function verificar(req: Request) {
  const db = supabaseAdmin();
  const { data, error } = await db.rpc("list_uncertain", { p_min_age_minutes: 5, p_limit: 20 });
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  const lista = (data ?? []) as { id: string; user_id: string; to_email: string }[];
  const tokens = new Map<string, string | null>();
  const r = { verificados: 0, confirmadosEnviados: 0, naoEncontrados: 0, semPermissao: 0, erros: 0 };
  const detalhesErro: string[] = [];

  for (const a of lista) {
    try {
      if (!tokens.has(a.user_id)) {
        try {
          tokens.set(a.user_id, await accessTokenDoUsuario(a.user_id));
        } catch {
          tokens.set(a.user_id, null);
        }
      }
      const token = tokens.get(a.user_id);
      if (!token) {
        r.erros++;
        continue;
      }
      const achado = await buscarEnviadoPorMessageId(token, messageIdDe(a.id));
      r.verificados++;
      if (!achado) {
        r.naoEncontrados++; // continua incerto
        continue;
      }
      const { data: novo, error: errRes } = await db.rpc("resolve_uncertain_application", {
        p_application_id: a.id,
        p_was_sent: true,
        p_message_id: achado,
      });
      if (errRes || novo !== "sent") {
        r.erros++;
        detalhesErro.push(`${a.id}: ${errRes?.message || "resolução não aplicada (estado mudou)"}`);
        continue;
      }
      r.confirmadosEnviados++;
    } catch (e) {
      if (e instanceof GmailErro && (e.tipo === "escopo" || e.tipo === "proibido")) {
        r.semPermissao++;
        tokens.set(a.user_id, null);
      } else {
        r.erros++;
        detalhesErro.push(`${a.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  return NextResponse.json({ ok: r.erros === 0, pendentes: lista.length, ...r, detalhesErro: detalhesErro.slice(0, 5) });
}

// ====================================================== usuário e respostas
type Usuario = { id: string; cookie: boolean }
const json = (b: unknown, status = 200) => NextResponse.json(b, { status })

// Aceita Bearer (API) ou a sessão em cookie do site. Com cookie, POST só da mesma origem (anti-CSRF).
async function usuario(req: Request): Promise<Usuario | null> {
  if (req.headers.get('authorization')) {
    const u = await usuarioDaRequisicao(req)
    return u ? { id: u.id, cookie: false } : null
  }
  if (req.method !== 'GET') {
    let host = ''
    try { host = new URL(req.headers.get('origin') || '').host } catch { return null }
    if (host !== req.headers.get('host')) return null
  }
  const { data: { user } } = await createClient().auth.getUser()
  return user ? { id: user.id, cookie: true } : null
}
const ehFormulario = (req: Request) => (req.headers.get('content-type') || '').includes('form')
const irPainel = (msg: string) =>
  NextResponse.redirect(`${urlApp()}/api/jobhunter/painel?msg=${encodeURIComponent(msg)}`, 303)
function responder(req: Request, corpo: Record<string, unknown>, status = 200, msg = 'Feito.') {
  return ehFormulario(req) ? irPainel(String(corpo.error || msg)) : json(corpo, status)
}

// ====================================================== automação
const MENSAGENS: Record<string, [number, string]> = {
  NO_PLAN: [403, 'Sua assinatura não está ativa.'],
  NO_GMAIL: [400, 'Conecte seu Gmail em /api/jobhunter/painel e tente de novo.'],
  NO_RESUME: [400, 'Envie seu currículo antes de iniciar a busca.'],
  NO_SETTINGS: [400, 'Preencha seu nome em /api/jobhunter/painel e tente de novo.'],
}

async function iniciar(req: Request, userId: string, keywords?: string) {
  const db = supabaseAdmin()
  if (keywords !== undefined) {
    const { error } = await db.from('automation_settings').upsert({ user_id: userId, keywords }, { onConflict: 'user_id' })
    if (error) {
      console.error('salvar palavras-chave:', error)
      return responder(req, { error: 'Não foi possível salvar as palavras-chave.' }, 500)
    }
  }
  const { data, error } = await db.rpc('start_run', { p_user: userId })
  if (error) {
    const k = Object.keys(MENSAGENS).find((c) => error.message.includes(c))
    if (k) return responder(req, { error: MENSAGENS[k][1], code: k }, MENSAGENS[k][0])
    console.error('start_run:', error)
    return responder(req, { error: 'Não foi possível iniciar a automação.' }, 500)
  }
  const r = data as { run_id: string; matched: number; queued: number }
  if (keywords !== undefined) await db.from('job_runs').update({ keywords }).eq('id', r.run_id)
  // Acorda o n8n; se falhar, o próximo ciclo dele assume a fila.
  if (process.env.N8N_WAKE_URL) {
    await fetch(process.env.N8N_WAKE_URL, {
      method: 'POST',
      headers: { 'x-internal-secret': process.env.INTERNAL_API_SECRET || '', 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(2500),
    }).catch(() => {})
  }
  return responder(req, { ok: true, job_id: r.run_id, ...r }, 200,
    `Automação iniciada: ${r.matched} vagas compatíveis, ${r.queued} novas na fila.`)
}

// ====================================================== pagamento (SyncPay)
// Contrato "transaction": X-SyncPay-Signature "t=...,v1=HMAC(t.corpo)". Legado "cashin": Bearer <segredo>.
function webhookAutentico(headers: Headers, corpo: string, segredo: string): boolean {
  const assinatura = (headers.get('x-syncpay-signature') || '').trim()

  // Formato usado pelo checkout atual do projeto: sha256=<HMAC do corpo bruto>.
  if (/^sha256=/i.test(assinatura)) {
    const recebida = assinatura.slice(7).trim().toLowerCase()
    const esperada = createHmac('sha256', segredo).update(corpo).digest('hex')
    return seguro(recebida, esperada)
  }

  // Formato com timestamp: t=<unix>,v1=<HMAC de timestamp.corpo>.
  if (assinatura) {
    const p = new Map(assinatura.split(',').map((x) => {
      const i = x.indexOf('=')
      return i < 0 ? [x.trim(), ''] : [x.slice(0, i).trim(), x.slice(i + 1).trim()]
    }))
    const t = p.get('t') || ''
    const timestamp = Number(t)
    if (!/^\d+$/.test(t) || !Number.isFinite(timestamp) ||
        Math.abs(Date.now() / 1000 - timestamp) > 300) return false
    const recebida = (p.get('v1') || '').toLowerCase()
    const esperada = createHmac('sha256', segredo).update(`${t}.${corpo}`).digest('hex')
    return seguro(recebida, esperada)
  }

  // Compatibilidade com integrações antigas que autenticam por Bearer.
  return seguro(headers.get('authorization') || '', `Bearer ${segredo}`)
}

async function webhookSyncpay(req: Request) {
  const segredo = process.env.SYNCPAY_WEBHOOK_SECRET
  const corpo = await req.text()
  if (!segredo || !webhookAutentico(req.headers, corpo, segredo)) {
    if (!segredo) console.error('SYNCPAY_WEBHOOK_SECRET não configurado')
    return json({ error: 'Assinatura inválida.' }, 401)
  }
  let body: any
  try { body = JSON.parse(corpo) } catch { return json({ error: 'Payload inválido.' }, 400) }
  const tx = body.transaction ?? body.data ?? body
  const id = String(tx.reference_id ?? tx.id ?? '')
  const s = String(tx.status ?? '').toLowerCase()
  const status = s === 'completed' ? 'paid' : s === 'refunded' ? 'refunded'
    : ['canceled', 'cancelled', 'expired', 'failed'].includes(s) ? 'canceled' : null
  if (!id || !status) return json({ ok: true, ignored: true })

  const db = supabaseAdmin()
  const { data: pg, error: e1 } = await db.from('pix_payments')
    .select('id, user_id, status').eq('syncpay_identifier', id).maybeSingle()
  if (e1) throw e1
  if (!pg) return json({ error: 'Pagamento não encontrado.' }, 404)
  // Entrega atrasada nunca desfaz pagamento confirmado ou reembolso.
  if (pg.status === 'refunded' || (pg.status === 'paid' && status === 'canceled')) return json({ ok: true, ignored: true })

  const agora = new Date().toISOString()
  if (pg.status !== status) {
    const { error } = await db.from('pix_payments')
      .update({ status, updated_at: agora, ...(status === 'paid' ? { paid_at: agora } : {}) }).eq('id', pg.id)
    if (error) throw error
  }
  const { data: pagos, error: e2 } = await db.from('pix_payments')
    .select('plan_type').eq('user_id', pg.user_id).eq('status', 'paid').order('created_at', { ascending: false })
  if (e2) throw e2
  // Premium pago prevalece (mesma regra do gatilho apply_paid_plan do banco).
  const plano = pagos?.some((x: { plan_type: string }) => x.plan_type === 'premium') ? 'premium' : pagos?.[0]?.plan_type ?? null
  const { error: e3 } = await db.from('profiles')
    .update({ subscription_active: Boolean(plano), plan_type: plano }).eq('id', pg.user_id)
  if (e3) throw e3
  return json({ ok: true })
}

// ====================================================== Gmail
async function gmailCallback(req: Request) {
  const q = new URL(req.url).searchParams
  if (q.get('error')) return irPainel('Conexão com o Google cancelada.')
  const estado = verificarEstado(q.get('state') || '')
  const code = q.get('code')
  const u = await usuario(req)
  // O estado precisa pertencer a quem está logado neste navegador.
  if (!estado || !code || !u || u.id !== estado.userId) return irPainel('Link expirado. Entre na sua conta e tente de novo.')
  try {
    const tok = await trocarCodigo(code)
    if (escoposFaltando(tok.scope).length) return irPainel('Marque a permissão de envio de e-mails na tela do Google.')
    if (!tok.refresh_token) return irPainel('O Google não devolveu a autorização permanente. Tente de novo.')
    const ident = await validarIdTokenGoogle(tok.id_token, { audiencia: clientIdGoogle(), nonce: estado.nonce })
    const db = supabaseAdmin()
    const { error } = await db.rpc('connect_gmail', { p_user: estado.userId, p_email: ident.email, p_refresh_token: tok.refresh_token })
    if (error) throw error
    return irPainel('Gmail conectado.')
  } catch (e) {
    console.error('gmail/callback:', e)
    return irPainel('Não foi possível conectar o Gmail.')
  }
}

// ====================================================== painel (HTML simples, sem JavaScript)
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const acao = (url: string, rotulo: string, extra = '') =>
  `<form method="post" action="/api/${url}" enctype="application/x-www-form-urlencoded">${extra}<button>${rotulo}</button></form>`
const oculto = (n: string, v: unknown) => `<input type="hidden" name="${n}" value="${esc(v)}">`

async function painel(req: Request) {
  const u = await usuario(req)
  if (!u) return NextResponse.redirect(`${urlApp()}/login`, 303)
  const sb: any = createClient()
  const [cfg, sum, hist] = await Promise.all([
    supabaseAdmin().from('automation_settings').select('*').eq('user_id', u.id).maybeSingle(),
    sb.rpc('my_summary'),
    sb.rpc('my_applications', { p_limit: 30, p_offset: 0 }),
  ])
  const erro = cfg.error || sum.error || hist.error
  if (erro) console.error('painel:', erro)
  const c: any = cfg.data || {}
  const r: any = sum.data || {}
  const campo = (n: string, rotulo: string, extra = '') =>
    `<label>${rotulo}<input name="${n}" value="${esc(c[n])}" ${extra}></label>`
  const marca = (n: string, rotulo: string) =>
    `<label><input type="checkbox" name="${n}" ${c[n] ? 'checked' : ''}> ${rotulo}</label>`
  const tipos = [['all', 'Todas'], ['agricola', 'Agrícolas'], ['naoagricola', 'Não agrícolas']]
  const linhas = ((hist.data || []) as any[]).map((a) =>
    `<li><b>${esc(a.status)}</b> · ${esc(a.title)} · ${esc(a.employer)} · ${esc(a.to_email)}${a.status === 'uncertain'
      ? '<p>Confira a pasta Enviados do Gmail:</p>'
        + acao('jobhunter/resolve', 'Foi enviado', oculto('application_id', a.id) + oculto('was_sent', 'true'))
        + acao('jobhunter/resolve', 'Não foi: reenviar', oculto('application_id', a.id) + oculto('was_sent', 'false')
          + '<label><input type="checkbox" name="confirmar_nao_enviado" required> Conferi, não foi enviado</label>')
      : ''}</li>`).join('')
  const msg = new URL(req.url).searchParams.get('msg')
  const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Automação | JobHunter</title><style>body{font:16px system-ui;max-width:40rem;margin:auto;padding:1rem;color:#10243A;background:#F5F8F9}
section{background:#fff;border:1px solid #D5DEE2;border-radius:8px;padding:1rem;margin:1rem 0}label{display:block;margin:.6rem 0}
input:not([type=checkbox]),select,textarea{display:block;width:100%;box-sizing:border-box;padding:.6rem;font:inherit}
button{background:#0E7C86;color:#fff;border:0;border-radius:6px;padding:.7rem 1rem;font:inherit;margin:.3rem 0}li{margin:.6rem 0;overflow-wrap:anywhere}</style>
<a href="/dashboard">← Painel</a><h1>Automação</h1>
${msg ? `<section role="status">${esc(msg)}</section>` : ''}${erro ? '<section>Erro ao ler o banco. Confira as permissões (SQL).</section>' : ''}
<section><h2>1. Gmail</h2><p>${r.gmail ? `${esc(r.gmail.address)} (${esc(r.gmail.status)})` : 'Não conectado.'}</p>
${acao('jobhunter/gmail/connect', 'Conectar Gmail')}${r.gmail?.status === 'connected' ? acao('jobhunter/gmail/disconnect', 'Desconectar') : ''}</section>
<section><h2>2. Preferências</h2><form method="post" action="/api/jobhunter/painel">
${campo('sender_name', 'Seu nome completo', 'required maxlength="100"')}
${campo('keywords', 'Cargos em inglês, separados por vírgula', 'placeholder="cook, waiter, landscape" maxlength="200"')}
<label>Tipo<select name="job_type">${tipos.map(([v, n]) => `<option value="${v}" ${c.job_type === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
${campo('states', 'Estados (ex.: TX, FL)')}${campo('cities', 'Cidades')}
${campo('min_wage', 'Salário por hora acima de (US$)', 'type="number" step="0.01" min="0"')}
<label>Vagas dos últimos (dias)<input name="max_job_age_days" type="number" min="1" max="60" value="${esc(c.max_job_age_days ?? 20)}"></label>
${marca('no_experience', 'Só sem experiência')}${marca('use_contact_email', 'Usar e-mail de contato quando não houver e-mail de candidatura')}
${campo('email_subject', 'Assunto (vazio = padrão)', 'maxlength="200"')}
<label>Texto do e-mail (vazio = padrão em inglês)<textarea name="email_body" rows="6">${esc(c.email_body)}</textarea></label>
<button>Salvar</button></form></section>
<section><h2>3. Envio</h2><p>${r.active ? 'Ativo' : 'Pausado'} · enviados em 24 h: ${esc(r.quota?.sent_24h ?? 0)} / ${esc(r.quota?.daily_limit ?? 0)} · na fila: ${esc(r.counts?.queued ?? 0)}</p>
${acao('jobhunter/start', 'Iniciar')}${acao('jobhunter/stop', 'Pausar')}</section>
<section><h2>Histórico</h2><ul>${linhas || '<li>Nada ainda.</li>'}</ul></section></html>`
  return new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
}

async function corpoDe(req: Request): Promise<Record<string, any>> {
  if (ehFormulario(req)) return Object.fromEntries((await req.formData()).entries())
  return req.json().catch(() => ({}))
}

async function salvarPreferencias(req: Request, userId: string) {
  const b = await corpoDe(req)
  const t = (n: string, max = 200) => String(b[n] ?? '').trim().slice(0, max)
  const { error } = await supabaseAdmin().from('automation_settings').upsert({
    user_id: userId,
    sender_name: t('sender_name', 100),
    keywords: t('keywords'),
    job_type: ['agricola', 'naoagricola'].includes(t('job_type')) ? t('job_type') : 'all',
    states: t('states'),
    cities: t('cities'),
    min_wage: Number(b.min_wage) > 0 ? Number(b.min_wage) : null,
    max_job_age_days: Math.min(Math.max(Math.round(Number(b.max_job_age_days)) || 20, 1), 60),
    no_experience: Boolean(b.no_experience),
    use_contact_email: Boolean(b.use_contact_email),
    email_subject: t('email_subject') || null,
    email_body: t('email_body', 5000) || null,
  }, { onConflict: 'user_id' })
  if (error) console.error('preferências:', error)
  return irPainel(error ? 'Não foi possível salvar.' : 'Preferências salvas. Toque em Iniciar para atualizar a fila.')
}

// ====================================================== roteador
type Ctx = { params: { rota: string[] } }

export async function GET(req: Request, { params }: Ctx) {
  const rota = params.rota.join('/')
  if (rota === 'jobhunter/painel') return painel(req)
  if (rota === 'jobhunter/gmail/callback') return gmailCallback(req)
  return json({ error: 'não encontrado' }, 404)
}

export async function POST(req: Request, { params }: Ctx) {
  const rota = params.rota.join('/')
  try {
    if (rota === 'webhooks/syncpay') return await webhookSyncpay(req)

    const interna = ({
      'jobhunter/internal/ingest': ingerir,
      'jobhunter/internal/tick': reservar,
      'jobhunter/internal/send': enviar,
      'jobhunter/internal/verify': verificar,
    } as Record<string, (r: Request) => Promise<Response>>)[rota]
    if (interna) return exigirInterno(req) ?? (await interna(req))

    const deUsuario = ['automation/start', 'jobhunter/start', 'jobhunter/stop', 'jobhunter/resolve',
      'jobhunter/painel', 'jobhunter/gmail/connect', 'jobhunter/gmail/disconnect']
    if (!deUsuario.includes(rota)) return json({ error: 'não encontrado' }, 404)
    const u = await usuario(req)
    if (!u) return json({ error: 'Faça login para continuar.' }, 401)
    const db = supabaseAdmin()

    if (rota === 'automation/start') {
      const b = await req.json().catch(() => ({}))
      const kw = typeof b.keywords === 'string' ? b.keywords.trim() : ''
      if (kw.length < 2 || kw.length > 200) return json({ error: 'Digite palavras-chave com 2 a 200 caracteres.' }, 400)
      return await iniciar(req, u.id, kw)
    }
    if (rota === 'jobhunter/start') return await iniciar(req, u.id)
    if (rota === 'jobhunter/painel') return await salvarPreferencias(req, u.id)
    if (rota === 'jobhunter/stop') {
      const { error } = await db.rpc('stop_run', { p_user: u.id })
      return responder(req, error ? { error: 'Não foi possível pausar.' } : { ok: true }, error ? 500 : 200, 'Automação pausada.')
    }
    if (rota === 'jobhunter/gmail/connect') {
      const { estado, nonce } = assinarEstado(u.id)
      const url = urlAutorizacao(estado, nonce)
      return ehFormulario(req) ? NextResponse.redirect(url, 303) : json({ url })
    }
    if (rota === 'jobhunter/gmail/disconnect') {
      await db.rpc('stop_run', { p_user: u.id })
      await revogarToken(u.id)
      const { error } = await db.rpc('revoke_gmail_connection', { p_user: u.id })
      return responder(req, error ? { error: 'Não foi possível desconectar.' } : { ok: true }, error ? 500 : 200, 'Gmail desconectado.')
    }
    // jobhunter/resolve — decisão sempre do usuário.
    const b = await corpoDe(req)
    const enviado = String(b.was_sent)
    if (!['true', 'false'].includes(enviado)) return responder(req, { error: 'Informe was_sent.' }, 400)
    if (enviado === 'false' && !b.confirmar_nao_enviado) {
      return responder(req, { error: 'Confirme que o e-mail NÃO foi enviado; reenviar pode duplicar.' }, 400)
    }
    const { data, error } = await db.rpc('resolve_uncertain_by_user', {
      p_user: u.id, p_application_id: String(b.application_id || ''), p_was_sent: enviado === 'true',
    })
    if (error || !data) return responder(req, { error: 'Candidatura não encontrada ou já resolvida.' }, 409)
    return responder(req, { ok: true, status: data })
  } catch (err) {
    console.error(`api/${rota}:`, err)
    return json({ error: 'Erro interno. Tente novamente.' }, 500)
  }
}
