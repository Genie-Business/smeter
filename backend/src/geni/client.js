// Client for the Geni (Calin) prepaid-meter head-end. Every endpoint is a POST
// returning { code, reason, result }; auth is a bearer JWT from /API/User/Login.
import { config } from '../config.js';
import { upstream } from '../util/errors.js';
import { headEndTime } from './parse.js';

export class GeniError extends Error {
  constructor(message, { status, code, path } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.path = path;
  }
}

function jwtExpiry(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : Date.now() + 60 * 60 * 1000;
  } catch {
    return Date.now() + 60 * 60 * 1000;
  }
}

const fmtDate = (d) => new Date(d).toISOString();

// The head-end reads the times in a date range about 7 hours off from the times
// it stores readings and events at, so a query skips the first hours of its
// range. Ask for a day either side and keep what really falls in the range.
const RANGE_PAD_MS = 24 * 60 * 60 * 1000;
const padded = (from, to) => [fmtDate(new Date(from).getTime() - RANGE_PAD_MS), fmtDate(new Date(to).getTime() + RANGE_PAD_MS)];
const within = (from, to) => {
  const lo = new Date(from).getTime();
  const hi = new Date(to).getTime();
  return (value) => {
    const t = headEndTime(value).getTime();
    return Number.isFinite(t) && t >= lo && t <= hi;
  };
};

// Remote-task status as the head-end console shows it: 0 standing by, 1 success, 2 failure.
const TASK_STATUS = { 0: 'pending', 1: 'success', 2: 'failed' };
// Smallest range skipped when the head-end can't read a stored reading.
const BAD_SLICE_MS = 60 * 60 * 1000;
// Most range splits one query may make around unreadable readings.
const MAX_SPLITS = 12;
// Meter phase type for load-profile queries (accepts a boolean for older callers).
const phaseParam = (v) => (v === true ? 1 : Number(v) || 0);

export class GeniClient {
  constructor(cfg = config.geni, fetchImpl = fetch) {
    this.cfg = cfg;
    this.fetch = fetchImpl;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.loggingIn = null;
  }

  async login() {
    const res = await this.raw('/API/User/Login', {
      userId: this.cfg.userId,
      password: this.cfg.password,
      company: this.cfg.company,
    }, { auth: false });
    const token = res?.token;
    if (!token) throw new GeniError('Meter head-end login returned no token', { path: '/API/User/Login' });
    this.token = token;
    this.tokenExpiresAt = jwtExpiry(token);
    return token;
  }

  async ensureToken() {
    if (this.token && this.tokenExpiresAt - Date.now() > 5 * 60 * 1000) return this.token;
    this.loggingIn ??= this.login().finally(() => {
      this.loggingIn = null;
    });
    return this.loggingIn;
  }

  async raw(path, body, { auth = true, retried = false } = {}) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/plain' };
    if (auth) headers.Authorization = `Bearer ${await this.ensureToken()}`;
    let response;
    try {
      response = await this.fetch(`${this.cfg.baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
      });
    } catch (err) {
      throw new GeniError(`Meter head-end unreachable: ${err.message}`, { path });
    }
    if (response.status === 401 && auth && !retried) {
      this.token = null;
      return this.raw(path, body, { auth, retried: true });
    }
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new GeniError(
        `No head-end API answered at this address (HTTP ${response.status}). Check the port: the API is usually :9200, the website :9201.`,
        { status: response.status, path },
      );
    }
    if (!response.ok) {
      throw new GeniError(json?.reason || `Meter head-end error ${response.status}`, { status: response.status, path });
    }
    const code = Number(json.code);
    if (json.code !== undefined && !this.cfg.successCodes.includes(code)) {
      throw new GeniError(json.reason || `Meter head-end rejected the request (code ${json.code})`, { code, path });
    }
    return json.result;
  }

  base(extra = {}) {
    return { company: this.cfg.company, ...extra };
  }

  async getMeter(meterId) {
    const result = await this.raw('/API/Meter/Read', this.base({ meterId, pageNumber: 1, pageSize: 5 }));
    const m = (result?.data ?? []).find((row) => String(row.meterId) === String(meterId));
    // isThreePhase is 0 (single-phase), 1 (three-phase) or 2 (three-phase on CTs);
    // the load-profile queries take the same value.
    return m ? { meterId: m.meterId, isThreePhase: Boolean(Number(m.isThreePhase)), phaseType: Number(m.isThreePhase) || 0, type: m.type } : null;
  }

  async getAccount(meterId) {
    const result = await this.raw('/API/Account/Read', this.base({ meterId, pageNumber: 1, pageSize: 5 }));
    return (result?.data ?? []).find((row) => String(row.meterId) === String(meterId)) ?? null;
  }

  async upsertCustomer({ customerId, customerName, phone, address }) {
    const row = this.base({ customerId, customerName, phone, address, type: this.cfg.customerType, remark: 'smeter' });
    const existing = await this.raw('/API/Customer/Read', this.base({ customerId, pageNumber: 1, pageSize: 1 }));
    const exists = (existing?.data ?? []).some((c) => c.customerId === customerId);
    await this.raw(exists ? '/API/Customer/Update' : '/API/Customer/Create', [row]);
  }

  /**
   * Put the meter on `tariffId`. An account is keyed by customer + meter, so a
   * meter that already has an account keeps it (and its customer); only its
   * tariff and region change. Returns the customer id the meter is billed under.
   */
  async bindAccount({ customerId, meterId, region, tariffId, tariffIdB }, existing) {
    const account = existing === undefined ? await this.getAccount(meterId) : existing;
    const billedTo = account?.customerId ?? customerId;
    // "region" refers to a head-end region record (by default the operator
    // user), not a free-text address: keep an existing account's region, and
    // use the operator's for new accounts.
    const row = this.base({
      customerId: billedTo,
      meterId,
      region: account?.region || this.cfg.region || this.cfg.userId || region,
      tariffId,
      // Required by the head-end on update (it errors without them, although the
      // API collection doesn't list them): the second-rate tariff and CT ratio.
      // The second-rate tariff prices source B on a dual-source meter (S2 tokens).
      tariffS2: tariffIdB ?? tariffId,
      ctRatio: account?.ctRatio ?? '1',
      remark: 'smeter',
    });
    await this.raw(account ? '/API/Account/Update' : '/API/Account/Create', [row]);
    return billedTo;
  }

  async upsertTariff({ tariffId, tariffName, price, tax = 0 }) {
    const row = this.base({ tariffId, tariffName, price, tax, remark: 'smeter landlord tariff' });
    const existing = await this.raw('/API/Tariff/Read', this.base({ tariffId, pageNumber: 1, pageSize: 1 }));
    const exists = (existing?.data ?? []).some((t) => t.tariffId === tariffId);
    await this.raw(exists ? '/API/Tariff/Update' : '/API/Tariff/Create', [row]);
  }

  async vendCredit({ meterId, amountNaira, serialNumber, source = 'a' }) {
    const r = await this.raw(source === 'b' ? '/API/Token/CreditToken/GenerateS2' : '/API/Token/CreditToken/Generate', this.base({
      meterId,
      amount: amountNaira,
      isPreview: false,
      isVendByTotalPaid: true,
      authorizationPassword: this.cfg.authorizationPassword,
      serialNumber,
    }));
    if (!r?.token) throw new GeniError('Token generation returned no token');
    let receiptId = String(r.receiptId ?? '');
    // The head-end sometimes answers a real vend with receiptId 0; the record has the real one.
    if (!receiptId || receiptId === '0') receiptId = (await this.findReceiptId({ meterId, token: r.token, source })) ?? receiptId;
    return {
      receiptId,
      token: String(r.token),
      units: Number(r.totalUnit ?? 0),
      totalPaid: Number(r.totalPaid ?? amountNaira),
      tax: Number(r.tax ?? 0),
    };
  }

  /**
   * A clear-credit token: keyed into the meter, it wipes the credit left on it
   * (source 'a' = PO 1, 'b' = PO 2's S2 register).
   */
  async clearCreditToken(meterId, source = 'a') {
    const path = source === 'b' ? '/API/Token/ClearCreditS2Token/Generate' : '/API/Token/ClearCreditToken/Generate';
    const r = await this.raw(path, this.base({ meterId }));
    if (!r?.token) throw new GeniError('Clear-credit token generation returned no token', { path });
    return { token: String(r.token).replace(/\D/g, ''), receiptId: r.receiptId == null ? null : String(r.receiptId) };
  }

  /** A power-limit token: keyed into the meter, it caps the load it allows (watts). */
  async powerLimitToken(meterId, maximumPower) {
    const path = '/API/Token/SetMaximumPowerLimitToken/Generate';
    const r = await this.raw(path, this.base({ meterId, maximumPower: Number(maximumPower) }));
    if (!r?.token) throw new GeniError('Power-limit token generation returned no token', { path });
    return { token: String(r.token).replace(/\D/g, ''), receiptId: r.receiptId == null ? null : String(r.receiptId) };
  }

  /**
   * The head-end's own records of tokens issued for a meter, newest first.
   * kind: credit | credit_s2 | clear_credit | clear_tamper | power_limit.
   */
  async tokenRecords(kind, meterId, { pageSize = 20 } = {}) {
    const path = {
      credit: '/API/Token/CreditTokenRecord/Read',
      credit_s2: '/API/Token/CreditTokenRecordS2/Read',
      clear_credit: '/API/Token/ClearCreditTokenRecord/Read',
      clear_tamper: '/API/Token/ClearTamperTokenRecord/Read',
      power_limit: '/API/Token/SetMaximumPowerLimitTokenRecord/Read',
    }[kind];
    if (!path) throw new GeniError(`Unknown token record kind ${kind}`);
    const result = await this.raw(path, this.base({ meterId, pageNumber: 1, pageSize }));
    return (result?.data ?? [])
      .filter((r) => String(r.meterId) === String(meterId))
      .map((r) => ({
        receiptId: r.receiptId == null ? null : String(r.receiptId),
        token: r.token == null ? null : String(r.token).replace(/\D/g, ''),
        units: r.totalUnit == null ? null : Number(r.totalUnit),
        paid: r.totalPaid == null ? null : Number(r.totalPaid),
        maximumPower: r.maximumPower == null ? null : Number(r.maximumPower),
        tariffId: r.tariffId ?? null,
        at: r.createDate ?? null,
        by: r.createId ?? null,
      }))
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }

  /**
   * A meter setting task: writes one setting (by its protocol id) on the meter
   * over GPRS. The protocol ids come from the head-end's DLMS list for the meter.
   */
  async settingTask({ customerId, meterId, protocolId, data }) {
    const result = await this.raw('/API/RemoteMeterTask/CreateSettingTask', [
      this.base({ customerId, meterId, protocolId: Number(protocolId), data: String(data ?? '') }),
    ]);
    return { taskId: extractTaskId(result) };
  }

  /** A clear-tamper token: keyed into the meter, it clears its tamper alarm. */
  async clearTamperToken(meterId) {
    const r = await this.raw('/API/Token/ClearTamperToken/Generate', this.base({ meterId }));
    if (!r?.token) throw new GeniError('Tamper token generation returned no token');
    return { token: String(r.token).replace(/\D/g, ''), receiptId: r.receiptId == null ? null : String(r.receiptId) };
  }

  /** Receipt id of the credit-token record for this meter + token, or null (never throws). */
  async findReceiptId({ meterId, token, source = 'a' }) {
    const digits = (t) => String(t).replace(/\D/g, '');
    try {
      // PO 2 (S2) tokens have their own record list.
      const path = source === 'b' ? '/API/Token/CreditTokenRecordS2/Read' : '/API/Token/CreditTokenRecord/Read';
      const result = await this.raw(path, this.base({ meterId, pageNumber: 1, pageSize: 20 }));
      const hit = (result?.data ?? [])
        .filter((row) => String(row.meterId) === String(meterId) && digits(row.token) === digits(token))
        .sort((a, b) => Number(b.receiptId) - Number(a.receiptId))[0];
      return hit && Number(hit.receiptId) > 0 ? String(hit.receiptId) : null;
    } catch {
      return null;
    }
  }

  async pushToken({ customerId, meterId, token }) {
    const result = await this.raw('/API/RemoteMeterTask/CreateTokenTask', [
      this.base({ customerId, meterId, protocolId: this.cfg.tokenTaskProtocolId, data: token }),
    ]);
    return { taskId: extractTaskId(result) };
  }

  async control({ customerId, meterId, action }) {
    const disconnect = action === 'disconnect';
    // The head-end console sends only the protocol id for relay switching
    // (20001 Switch Off, 20000 Switch On); `data` is added only if configured.
    const data = disconnect ? this.cfg.disconnectData : this.cfg.reconnectData;
    const result = await this.raw('/API/RemoteMeterTask/CreateControlTask', [
      this.base({
        customerId,
        meterId,
        protocolId: disconnect ? this.cfg.disconnectProtocolId : this.cfg.reconnectProtocolId,
        ...(data ? { data } : {}),
      }),
    ]);
    return { taskId: extractTaskId(result) };
  }

  /**
   * Outcome of a remote task: 'pending' (standing by), 'success' or 'failed', or
   * null when the task isn't found. kind: 'control' | 'token' | 'reading' | 'setting'.
   */
  async taskStatus(kind, taskId) {
    const path = { control: 'GetControlTask', token: 'GetTokenTask', reading: 'GetReadingTask', setting: 'GetSettingTask' }[kind];
    const result = await this.raw(`/API/RemoteMeterTask/${path}`, this.base({ lang: 'en', id: Number(taskId), pageNumber: 1, pageSize: 5 }));
    const row = (result?.data ?? []).find((t) => String(t.id) === String(taskId));
    if (!row) return null;
    return { status: TASK_STATUS[Number(row.status)] ?? 'pending', updatedAt: row.updateDate ?? null };
  }

  async onlineStatus(meterId) {
    const result = await this.raw('/API/GPRSOnlineStatus/View', this.base({ meterId }));
    // The head-end returns the meter's connect/disconnect history; the latest row is the current state.
    const stamp = (r) => headEndTime(r.statusUpdateDate).getTime() || 0;
    const row = (Array.isArray(result) ? result : [result])
      .filter((r) => r && String(r.meterId) === String(meterId))
      .sort((a, b) => stamp(b) - stamp(a))[0];
    if (!row) return { online: false, lastSeen: null };
    const online = row.isOnline === true || row.isOnline === 'true' || row.isOnline === 1;
    const seen = row.statusUpdateDate ? headEndTime(row.statusUpdateDate) : null;
    return { online, lastSeen: seen && !Number.isNaN(seen.getTime()) ? seen.toISOString() : null };
  }

  /** Curve rows within [from, to]: asks the head-end for a padded range, then keeps the real ones. */
  async curve(path, args) {
    const lo = new Date(new Date(args.from).getTime() - RANGE_PAD_MS);
    const hi = new Date(new Date(args.to).getTime() + RANGE_PAD_MS);
    const rows = await this.curveRange(path, { ...args, from: lo, to: hi });
    const inRange = within(args.from, args.to);
    return rows.filter((r) => inRange(r.currentDate ?? r.createDate));
  }

  async curveRange(path, args, budget = { splits: MAX_SPLITS }) {
    const { from, to } = args;
    try {
      return await this.curvePages(path, args);
    } catch (err) {
      // The head-end fails the whole query (code 99, "non-parsable characters")
      // when a stored reading in the range is corrupt. Split the range so the
      // good readings still come through, and skip the slices that fail; a
      // budget keeps a badly corrupted stretch from turning into dozens of calls.
      if (!(err instanceof GeniError) || err.code !== 99) throw err;
      const span = new Date(to) - new Date(from);
      if (span <= BAD_SLICE_MS || budget.splits <= 0) {
        console.warn(`[geni] skipping unreadable readings ${fmtDate(from)}..${fmtDate(to)} for meter ${args.meterId}`);
        return [];
      }
      budget.splits -= 1;
      const mid = new Date(new Date(from).getTime() + Math.floor(span / 2));
      const first = await this.curveRange(path, { ...args, to: mid }, budget);
      const second = await this.curveRange(path, { ...args, from: mid }, budget);
      return [...first, ...second];
    }
  }

  async curvePages(path, { meterId, isThreePhase, from, to, maxPages = 20 }) {
    const rows = [];
    for (let page = 1; page <= maxPages; page++) {
      const result = await this.raw(path, {
        lang: 'en',
        IsThreePhase: phaseParam(isThreePhase),
        pageNumber: page,
        pageSize: 500,
        meterId,
        createDateRange: [fmtDate(from), fmtDate(to)],
        Company: this.cfg.company,
      });
      const data = result?.data ?? [];
      rows.push(...data);
      if (data.length < 500 || rows.length >= (result?.total ?? 0)) break;
    }
    return rows;
  }

  loadProfile(args) {
    return this.curve('/API/LoadProfile/ElectricEnergyCurve', args);
  }

  instantaneous(args) {
    return this.curve('/API/LoadProfile/InstantaneousValueCurve', { maxPages: 1, ...args });
  }

  /**
   * Ask the meter to report one register (by its reading protocol id). The
   * answer arrives later as a reading-task record; see readingTasks().
   */
  async readingTask({ customerId, meterId, protocolId }) {
    const result = await this.raw('/API/RemoteMeterTask/CreateReadingTask', [
      this.base({ customerId, meterId, protocolId: Number(protocolId) }),
    ]);
    return { taskId: extractTaskId(result) };
  }

  /** Recent reading-task records for a meter, newest first. */
  async readingTasks(meterId, { pageSize = 40 } = {}) {
    const result = await this.raw('/API/RemoteMeterTask/GetReadingTask', this.base({ lang: 'en', meterId, pageNumber: 1, pageSize }));
    const when = (v) => (v ? headEndTime(v) : null);
    return (result?.data ?? [])
      .filter((t) => String(t.meterId) === String(meterId))
      .map((t) => ({
        id: String(t.id),
        name: String(t.dataPrefix || t.name || ''),
        data: t.data == null ? null : String(t.data),
        status: TASK_STATUS[Number(t.status)] ?? 'pending',
        createdAt: when(t.createDate),
        updatedAt: when(t.updateDate),
      }))
      .filter((t) => t.createdAt && !Number.isNaN(t.createdAt.getTime()))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async events({ meterId, from, to, maxPages = 4 }) {
    const data = [];
    for (let page = 1; page <= maxPages; page++) {
      const result = await this.raw('/API/EventNotification/Read', this.base({
        meterId,
        lang: 'en',
        currentDateRange: padded(from, to),
        pageNumber: page,
        pageSize: 50,
      }));
      const rows = result?.data ?? [];
      data.push(...rows);
      if (rows.length < 50) break;
    }
    const inRange = within(from, to);
    return data.filter((e) => inRange(e.currentDate ?? e.createDate)).map((e) => ({
      at: headEndTime(e.currentDate ?? e.createDate).toISOString(),
      code: e.eventCode,
      content: e.eventContent,
    }));
  }
}

function extractTaskId(result) {
  if (result == null) return null;
  if (typeof result === 'number' || typeof result === 'string') return String(result);
  if (Array.isArray(result)) return result.length ? extractTaskId(result[0]) : null;
  return result.id != null ? String(result.id) : null;
}

/** Map head-end failures to a 502 for API callers. */
export function asUpstream(err) {
  if (err instanceof GeniError) return upstream(err.message, { path: err.path, code: err.code });
  return err;
}
