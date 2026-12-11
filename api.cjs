const express = require('express')
const { Pool } = require('pg')
const path = require('path')
const cors = require('cors')
const ExcelJS = require('exceljs')
const crypto = require('crypto')

const app = express()
app.set('trust proxy', 1)
const PORT = process.env.PORT || 3737

// DB接続
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
})

app.use(cors())
app.use(express.json())

// ============ DB初期化 ============
async function initDB() {
  const client = await pool.connect()
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS staff (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        pin TEXT NOT NULL,
        hourly_rate INTEGER NOT NULL,
        employment_type TEXT NOT NULL,
        active BOOLEAN NOT NULL DEFAULT true
      )
    `)
    await client.query('ALTER TABLE staff ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true')
    await client.query('ALTER TABLE staff ADD COLUMN IF NOT EXISTS kana TEXT')
    await client.query('ALTER TABLE staff ADD COLUMN IF NOT EXISTS join_date TEXT')
    await client.query('ALTER TABLE staff ADD COLUMN IF NOT EXISTS retire_date TEXT')
    // 金谷さんの読みの訂正（以前に入れた「かなや」を置き換える）
    await client.query("UPDATE staff SET kana='かなたに・さおり' WHERE id='staff012' AND kana IN ('かなや', 'かなや　さおり', 'かなや・さおり')")
    // 在籍者のふりがなの初期値。未入力か、名字だけの場合にだけ入れる（手で直した値は残す）
    for (const [id, sei, mei] of [['staff012', 'かなたに', 'さおり'],['staff013', 'かわい', 'ひろこ'], ['staff007', 'とみなが', 'まみ'], ['staff008', 'にしむら', 'さとみ'], ['staff010', 'はた', 'しおり']]) {
      await client.query("UPDATE staff SET kana=$1 WHERE id=$2 AND (kana IS NULL OR kana='' OR kana=$3 OR kana=$4)", [`${sei}・${mei}`, id, sei, `${sei}　${mei}`])
    }
    await client.query(`
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY,
        staff_id TEXT NOT NULL,
        clock_in TIMESTAMPTZ NOT NULL,
        clock_out TIMESTAMPTZ,
        transportation_fee INTEGER DEFAULT 0,
        transportation_round_trip INTEGER DEFAULT 0,
        note TEXT DEFAULT '',
        break_req_minutes INTEGER,
        break_req_reason TEXT,
        break_req_status TEXT,
        break_req_comment TEXT,
        break_req_at TIMESTAMPTZ,
        break_start TIMESTAMPTZ,
        break_end TIMESTAMPTZ
      )
    `)
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS break_start TIMESTAMPTZ')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS break_end TIMESTAMPTZ')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS out_req_time TIMESTAMPTZ')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS out_req_reason TEXT')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS out_req_status TEXT')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS out_req_comment TEXT')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS out_req_at TIMESTAMPTZ')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS in_req_time TIMESTAMPTZ')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS in_req_reason TEXT')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS in_req_status TEXT')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS in_req_comment TEXT')
    await client.query('ALTER TABLE records ADD COLUMN IF NOT EXISTS in_req_at TIMESTAMPTZ')
    // 初期スタッフ登録
    const { rows } = await client.query('SELECT COUNT(*) FROM staff')
    if (parseInt(rows[0].count) === 0) {
      const initial = [
        ['staff001','スタッフ001','1001',1300,'parttime'],
        ['staff002','スタッフ002','1002',1400,'contract'],
        ['staff003','スタッフ003','1003',1500,'parttime'],
        ['staff004','スタッフ004','1004',1300,'contract'],
        ['staff005','スタッフ005','1005',1400,'parttime'],
      ]
      for (const s of initial) {
        await client.query(
          'INSERT INTO staff (id, name, pin, hourly_rate, employment_type) VALUES ($1,$2,$3,$4,$5)',
          s
        )
      }
    }
    console.log('DB initialized')
  } finally {
    client.release()
  }
}

// ============ ヘルパー ============
function rowToRecord(r) {
  return {
    id: r.id,
    staffId: r.staff_id,
    clockIn: r.clock_in ? r.clock_in.toISOString() : null,
    clockOut: r.clock_out ? r.clock_out.toISOString() : null,
    transportationFee: r.transportation_fee || 0,
    transportationRoundTrip: r.transportation_round_trip || 0,
    note: r.note || '',
    breakRequest: r.break_req_status ? {
      requestedBreakMinutes: r.break_req_minutes,
      reason: r.break_req_reason,
      status: r.break_req_status,
      adminComment: r.break_req_comment,
      requestedAt: r.break_req_at ? r.break_req_at.toISOString() : null,
    } : null,
    breakStart: r.break_start ? r.break_start.toISOString() : null,
    breakEnd: r.break_end ? r.break_end.toISOString() : null,
    clockOutRequest: r.out_req_status ? {
      requestedTime: r.out_req_time ? r.out_req_time.toISOString() : null,
      reason: r.out_req_reason,
      status: r.out_req_status,
      adminComment: r.out_req_comment,
      requestedAt: r.out_req_at ? r.out_req_at.toISOString() : null,
    } : null,
    clockInRequest: r.in_req_status ? {
      requestedTime: r.in_req_time ? r.in_req_time.toISOString() : null,
      reason: r.in_req_reason,
      status: r.in_req_status,
      adminComment: r.in_req_comment,
      requestedAt: r.in_req_at ? r.in_req_at.toISOString() : null,
    } : null,
  }
}

function generateId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}

// ============ 認証（署名付き通行証） ============
const SESSION_HOURS = 12
const SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256')
  .update(String(process.env.ADMIN_PASSWORD) + String(process.env.DATABASE_URL)).digest('hex')

function signToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + SESSION_HOURS * 3600 * 1000 })).toString('base64url')
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url')
  return `${body}.${sig}`
}

function verifyToken(token) {
  if (!token) return null
  const [body, sig] = token.split('.')
  if (!body || !sig) return null
  const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url')
  const a = Buffer.from(sig), b = Buffer.from(expected)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString())
    return p.exp > Date.now() ? p : null
  } catch { return null }
}

function requireAuth(req, res, next) {
  const h = req.headers.authorization || ''
  const user = verifyToken(h.startsWith('Bearer ') ? h.slice(7) : '')
  if (!user) return res.status(401).json({ error: 'unauthorized' })
  req.user = user
  next()
}

function requireAdmin(req, res, next) {
  if (req.user?.type !== 'admin') return res.status(403).json({ error: 'forbidden' })
  next()
}

// 五十音順（ふりがな未入力の人は氏名で並べる）
function sortByKana(list) {
  return [...list].sort((a, b) => (a.kana || a.name).localeCompare(b.kana || b.name, 'ja'))
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest()
  const hb = crypto.createHash('sha256').update(String(b)).digest()
  return crypto.timingSafeEqual(ha, hb)
}

// ログイン連続失敗の制限（5回失敗で10分間ロック）
const attempts = new Map()
function isLocked(key) {
  const a = attempts.get(key)
  return !!(a && a.until && a.until > Date.now())
}
function recordFailure(key) {
  const a = attempts.get(key) || { count: 0, until: 0 }
  a.count += 1
  if (a.count >= 5) { a.until = Date.now() + 10 * 60 * 1000; a.count = 0 }
  attempts.set(key, a)
}

// ============ API: ログイン ============
app.post('/api/login-admin', (req, res) => {
  const key = `${req.ip}|admin`
  if (isLocked(key)) return res.status(429).json({ error: 'locked' })
  const { password } = req.body
  if (password && process.env.ADMIN_PASSWORD && safeEqual(password, process.env.ADMIN_PASSWORD)) {
    attempts.delete(key)
    res.json({ token: signToken({ type: 'admin' }) })
  } else {
    recordFailure(key)
    res.status(401).json({ error: 'invalid' })
  }
})

app.post('/api/login-staff', async (req, res) => {
  const { staffId, pin } = req.body
  const key = `${req.ip}|${staffId}`
  if (isLocked(key)) return res.status(429).json({ error: 'locked' })
  const { rows } = await pool.query('SELECT * FROM staff WHERE id=$1 AND active = true', [String(staffId)])
  if (rows.length === 0 || !pin || !safeEqual(pin, rows[0].pin)) {
    recordFailure(key)
    return res.status(401).json({ error: 'invalid' })
  }
  attempts.delete(key)
  const s = rows[0]
  res.json({
    token: signToken({ type: 'staff', id: s.id }),
    staff: { id: s.id, name: s.name, kana: s.kana || '', hourlyRate: s.hourly_rate, employmentType: s.employment_type, active: s.active },
  })
})

// ============ API: スタッフ ============
// ログイン画面用：在籍中スタッフの氏名のみ（PIN・時給は返さない）
app.get('/api/staff-names', async (req, res) => {
  const { rows } = await pool.query('SELECT id, name, kana FROM staff WHERE active = true ORDER BY id')
  res.json(sortByKana(rows).map(r => ({ id: r.id, name: r.name, kana: r.kana || '', active: true })))
})

app.get('/api/staff', requireAuth, async (req, res) => {
  const isAdmin = req.user.type === 'admin'
  const { rows } = isAdmin
    ? await pool.query('SELECT * FROM staff ORDER BY id')
    : await pool.query('SELECT * FROM staff WHERE id=$1', [req.user.id])
  res.json(rows.map(r => ({
    id: r.id, name: r.name, kana: r.kana || '', ...(isAdmin ? { pin: r.pin, joinDate: r.join_date || '', retireDate: r.retire_date || '' } : {}),
    hourlyRate: r.hourly_rate, employmentType: r.employment_type,
    active: r.active,
  })))
})

app.post('/api/staff', requireAuth, requireAdmin, async (req, res) => {
  const { id, name, pin, hourlyRate, employmentType, kana = '', joinDate = '', retireDate = '' } = req.body
  await pool.query(
    'INSERT INTO staff (id, name, pin, hourly_rate, employment_type, active, kana, join_date, retire_date) VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8)',
    [id, name, pin, hourlyRate, employmentType, kana, joinDate, retireDate]
  )
  res.json({ id, name, kana, joinDate, retireDate, pin, hourlyRate, employmentType, active: true })
})

app.put('/api/staff/:id', requireAuth, requireAdmin, async (req, res) => {
  const { name, pin, hourlyRate, employmentType, active, kana, joinDate, retireDate } = req.body
  await pool.query(
    'UPDATE staff SET name=$1, pin=$2, hourly_rate=$3, employment_type=$4, active=$5, kana=COALESCE($7, kana), join_date=COALESCE($8, join_date), retire_date=COALESCE($9, retire_date) WHERE id=$6',
    [name, pin, hourlyRate, employmentType, active !== false, req.params.id, kana ?? null, joinDate ?? null, retireDate ?? null]
  )
  res.json({ id: req.params.id, name, pin, hourlyRate, employmentType, active: active !== false })
})

app.delete('/api/staff/:id', requireAuth, requireAdmin, async (req, res) => {
  await pool.query('DELETE FROM staff WHERE id=$1', [req.params.id])
  res.json({ ok: true })
})

// ============ API: 勤怠記録 ============
// 打刻時刻：端末の時刻が直近15分以内ならそれを採用し、それ以外はサーバー時刻にする
function punchTime(iso) {
  const t = iso ? new Date(iso).getTime() : NaN
  const now = Date.now()
  if (!Number.isNaN(t) && t <= now + 120000 && t >= now - 900000) return new Date(t)
  return new Date(now)
}

app.get('/api/records', requireAuth, async (req, res) => {
  const { rows } = req.user.type === 'admin'
    ? await pool.query('SELECT * FROM records ORDER BY clock_in DESC')
    : await pool.query('SELECT * FROM records WHERE staff_id=$1 ORDER BY clock_in DESC', [req.user.id])
  res.json(rows.map(rowToRecord))
})

app.post('/api/records', requireAuth, async (req, res) => {
  const isAdmin = req.user.type === 'admin'
  const b = req.body
  const staffId = isAdmin ? String(b.staffId) : req.user.id
  const clockOut = isAdmin && b.clockOut ? new Date(b.clockOut) : null
  // 端末が付けた登録番号。同じ番号の再送は「登録済みの記録」を返すだけにして、二重登録を防ぐ
  const clientId = typeof b.clientId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(b.clientId) ? b.clientId : null
  const findExisting = async () => {
    if (!clientId) return null
    const { rows: ex } = await pool.query('SELECT * FROM records WHERE id=$1', [clientId])
    return ex[0] || null
  }
  const dup = await findExisting()
  if (dup) {
    if (dup.staff_id !== staffId) return res.status(403).json({ error: 'forbidden' })
    return res.json(rowToRecord(dup))
  }
  // 退勤のない（出勤中の）記録は、同じスタッフに1件まで
  if (!clockOut) {
    const { rows: open } = await pool.query('SELECT id FROM records WHERE staff_id=$1 AND clock_out IS NULL', [staffId])
    if (open.length > 0) return res.status(409).json({ error: 'already clocked in' })
  }
  const id = clientId || generateId()
  const clockIn = isAdmin ? new Date(b.clockIn) : punchTime(b.clockIn)
  try {
    await pool.query(
      `INSERT INTO records (id, staff_id, clock_in, clock_out, transportation_fee, transportation_round_trip, note, break_start, break_end)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, staffId, clockIn, clockOut,
        isAdmin ? (b.transportationFee ?? 0) : 0, isAdmin ? (b.transportationRoundTrip ?? 0) : 0,
        isAdmin ? (b.note ?? '') : '',
        isAdmin && b.breakStart ? new Date(b.breakStart) : null, isAdmin && b.breakEnd ? new Date(b.breakEnd) : null]
    )
  } catch (e) {
    // 同じ登録番号が同時に届いた場合は、先に入った記録を返す
    const again = await findExisting()
    if (again && again.staff_id === staffId) return res.json(rowToRecord(again))
    throw e
  }
  const { rows } = await pool.query('SELECT * FROM records WHERE id=$1', [id])
  res.json(rowToRecord(rows[0]))
})

app.put('/api/records/:id', requireAuth, async (req, res) => {
  const { rows: found } = await pool.query('SELECT * FROM records WHERE id=$1', [req.params.id])
  if (found.length === 0) return res.status(404).json({ error: 'not found' })
  const cur = found[0]
  const isStaff = req.user.type === 'staff'
  if (isStaff && cur.staff_id !== req.user.id) return res.status(403).json({ error: 'forbidden' })
  const b = req.body
  const has = k => Object.prototype.hasOwnProperty.call(b, k)
  // 送られてきた項目だけ更新し、送られていない項目は現在の値を保つ
  let clockInVal = b.clockIn ? new Date(b.clockIn) : cur.clock_in
  let clockOutVal = has('clockOut') ? (b.clockOut ? new Date(b.clockOut) : null) : cur.clock_out
  let breakStartVal = has('breakStart') ? (b.breakStart ? new Date(b.breakStart) : null) : cur.break_start
  let breakEndVal = has('breakEnd') ? (b.breakEnd ? new Date(b.breakEnd) : null) : cur.break_end
  let br = has('breakRequest') ? b.breakRequest : undefined
  let or = has('clockOutRequest') ? b.clockOutRequest : undefined
  let ir = has('clockInRequest') ? b.clockInRequest : undefined

  // スタッフ本人が変えられるのは、打刻（未入力の項目に1回だけ）・交通費・備考・各種の申請登録のみ
  if (isStaff) {
    clockInVal = cur.clock_in
    clockOutVal = has('clockOut') && b.clockOut && !cur.clock_out ? punchTime(b.clockOut) : cur.clock_out
    breakStartVal = has('breakStart') && b.breakStart && !cur.break_start ? punchTime(b.breakStart) : cur.break_start
    breakEndVal = has('breakEnd') && b.breakEnd && !cur.break_end && cur.break_start ? punchTime(b.breakEnd) : cur.break_end
    const canRequest = st => !st || st === 'rejected'
    if (br !== undefined) {
      const m = Number(br?.requestedBreakMinutes)
      const ok = br && br.status === 'pending' && canRequest(cur.break_req_status)
        && Number.isInteger(m) && m >= 0 && m <= 480 && String(br.reason || '').trim()
      if (!ok) br = undefined
      else br = { ...br, requestedBreakMinutes: m, reason: String(br.reason).slice(0, 500), adminComment: null, requestedAt: new Date().toISOString() }
    }
    if (or !== undefined) {
      const t = new Date(or?.requestedTime)
      const ok = or && or.status === 'pending' && canRequest(cur.out_req_status)
        && !Number.isNaN(t.getTime()) && t > cur.clock_in && t.getTime() <= Date.now() + 120000
        && String(or.reason || '').trim()
      if (!ok) or = undefined
      else or = { ...or, requestedTime: t.toISOString(), reason: String(or.reason).slice(0, 500), adminComment: null, requestedAt: new Date().toISOString() }
    }
    if (ir !== undefined) {
      const t = new Date(ir?.requestedTime)
      // 出勤時刻の修正：未来ではなく、退勤済みなら退勤より前であること
      const ok = ir && ir.status === 'pending' && canRequest(cur.in_req_status)
        && !Number.isNaN(t.getTime()) && t.getTime() <= Date.now() + 120000
        && (!cur.clock_out || t < cur.clock_out)
        && String(ir.reason || '').trim()
      if (!ok) ir = undefined
      else ir = { ...ir, requestedTime: t.toISOString(), reason: String(ir.reason).slice(0, 500), adminComment: null, requestedAt: new Date().toISOString() }
    }
  }
  await pool.query(`
    UPDATE records SET
      clock_in = $1, clock_out = $2,
      transportation_fee = $3, transportation_round_trip = $4, note = $5,
      break_req_minutes = $6, break_req_reason = $7, break_req_status = $8,
      break_req_comment = $9, break_req_at = $10,
      break_start = $11, break_end = $12,
      out_req_time = $13, out_req_reason = $14, out_req_status = $15,
      out_req_comment = $16, out_req_at = $17,
      in_req_time = $18, in_req_reason = $19, in_req_status = $20,
      in_req_comment = $21, in_req_at = $22
    WHERE id = $23
  `, [
    clockInVal,
    clockOutVal,
    has('transportationFee') ? (b.transportationFee ?? 0) : cur.transportation_fee,
    has('transportationRoundTrip') ? (b.transportationRoundTrip ?? 0) : cur.transportation_round_trip,
    has('note') ? (b.note ?? '') : cur.note,
    br === undefined ? cur.break_req_minutes : (br?.requestedBreakMinutes ?? null),
    br === undefined ? cur.break_req_reason : (br?.reason ?? null),
    br === undefined ? cur.break_req_status : (br?.status ?? null),
    br === undefined ? cur.break_req_comment : (br?.adminComment ?? null),
    br === undefined ? cur.break_req_at : (br?.requestedAt ?? null),
    breakStartVal,
    breakEndVal,
    or === undefined ? cur.out_req_time : (or?.requestedTime ?? null),
    or === undefined ? cur.out_req_reason : (or?.reason ?? null),
    or === undefined ? cur.out_req_status : (or?.status ?? null),
    or === undefined ? cur.out_req_comment : (or?.adminComment ?? null),
    or === undefined ? cur.out_req_at : (or?.requestedAt ?? null),
    ir === undefined ? cur.in_req_time : (ir?.requestedTime ?? null),
    ir === undefined ? cur.in_req_reason : (ir?.reason ?? null),
    ir === undefined ? cur.in_req_status : (ir?.status ?? null),
    ir === undefined ? cur.in_req_comment : (ir?.adminComment ?? null),
    ir === undefined ? cur.in_req_at : (ir?.requestedAt ?? null),
    req.params.id,
  ])
  const { rows } = await pool.query('SELECT * FROM records WHERE id=$1', [req.params.id])
  res.json(rowToRecord(rows[0]))
})

app.delete('/api/records/:id', requireAuth, requireAdmin, async (req, res) => {
  await pool.query('DELETE FROM records WHERE id=$1', [req.params.id])
  res.json({ ok: true })
})

// ============ Excel エクスポート ============
function toHHMM(mins) {
  if (!mins) return ''
  const h = Math.floor(Math.abs(mins) / 60)
  const m = Math.round(Math.abs(mins) % 60)
  return `${h}:${String(m).padStart(2, '0')}`
}

function calcBreakMins(r) {
  if (r.break_req_status === 'approved') return r.break_req_minutes ?? 0
  if (r.break_start && r.break_end) return Math.round((new Date(r.break_end) - new Date(r.break_start)) / 60000)
  if (r.clock_in && r.clock_out) {
    const gross = (new Date(r.clock_out) - new Date(r.clock_in)) / 60000
    return gross > 480 ? 60 : gross > 360 ? 45 : 0
  }
  return 0
}

function calcLateNightMins(r) {
  if (!r.clock_in || !r.clock_out) return 0
  let mins = 0, cur = new Date(r.clock_in)
  const end = new Date(r.clock_out)
  while (cur < end) {
    const h = cur.getHours()
    const late = h >= 22 || h < 5
    let next = new Date(cur)
    if (h >= 22) { next.setDate(next.getDate() + 1); next.setHours(0, 0, 0, 0) }
    else if (h < 5) next.setHours(5, 0, 0, 0)
    else next.setHours(22, 0, 0, 0)
    if (next > end) next = new Date(end)
    if (late) mins += (next - cur) / 60000
    cur = next
  }
  return mins
}

app.get('/api/export/monthly', requireAuth, requireAdmin, async (req, res) => {
  const year  = parseInt(req.query.year)
  const month = parseInt(req.query.month)
  if (!year || !month) return res.status(400).json({ error: 'year/month required' })

  const staffList = sortByKana((await pool.query('SELECT * FROM staff ORDER BY id')).rows)
  const { rows: records }   = await pool.query(
    'SELECT * FROM records WHERE clock_in >= $1 AND clock_in < $2',
    [new Date(year, month - 1, 1), new Date(year, month, 1)]
  )

  const daysInMonth = new Date(year, month, 0).getDate()
  const dayNames    = ['日','月','火','水','木','金','土']
  const wb = new ExcelJS.Workbook()

  // ===== 共通スタイル =====
  const navy    = 'FF1F3864'
  const gold    = 'FFFFF2CC'
  const blue    = 'FFD6E4F0'
  const satC    = 'FFDDEBF7'
  const sunC    = 'FFFCE4EC'
  const gray    = 'FFF5F5F5'
  const fill = c => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: c } })
  const thin = { style: 'thin', color: { argb: 'FFCCCCCC' } }
  const med  = { style: 'medium', color: { argb: 'FF888888' } }
  const bdr  = { top: thin, left: thin, bottom: thin, right: thin }
  const C    = { horizontal: 'center', vertical: 'middle' }
  const R    = { horizontal: 'right',  vertical: 'middle' }
  const L    = { horizontal: 'left',   vertical: 'middle' }

  const setCell = (ws, row, col, val, opts = {}) => {
    const c = ws.getCell(row, col)
    c.value = val
    if (opts.fill)   c.fill      = fill(opts.fill)
    if (opts.font)   c.font      = opts.font
    if (opts.align)  c.alignment = opts.align
    if (opts.numFmt) c.numFmt    = opts.numFmt
    if (opts.border !== false) c.border = opts.border || bdr
    return c
  }

  // ===== スタッフ別集計データを先に計算 =====
  const staffSummaries = staffList.map(staff => {
    const recs = records.filter(r => r.staff_id === staff.id)
    let workDays = 0, workMins = 0, lateNightMins = 0, transA = 0, transB = 0
    const byDay = {}
    for (const r of recs) {
      const d = new Date(r.clock_in).getDate()
      byDay[d] = r
      if (r.clock_out) {
        workDays++
        const gross = (new Date(r.clock_out) - new Date(r.clock_in)) / 60000
        workMins += Math.max(0, gross - calcBreakMins(r))
        lateNightMins += calcLateNightMins(r)
      }
      transA += r.transportation_fee || 0
      transB += r.transportation_round_trip || 0
    }
    const laborPay = Math.round(staff.hourly_rate * workMins / 60)
    return { staff, byDay, workDays, workMins, lateNightMins, transA, transB, laborPay, total: laborPay + transA + transB }
  })

  // ===================================
  // シート①：月次サマリー
  // ===================================
  const ws1 = wb.addWorksheet('月次サマリー')
  ws1.views = [{ state: 'frozen', xSplit: 0, ySplit: 3 }]

  // タイトル
  ws1.mergeCells(1, 1, 1, 10)
  setCell(ws1, 1, 1, `日本橋法律特許事務所　勤務実績表　${year}年${month}月`, {
    fill: navy, font: { bold: true, size: 13, color: { argb: 'FFFFFFFF' } }, align: C
  })
  ws1.getRow(1).height = 26

  // 空行
  ws1.getRow(2).height = 6

  // ヘッダー
  const s1headers = ['氏名','区分','出勤日数','勤務時間','深夜時間','時給','労働報酬','交通費(片道)','交通費(往復)','支払合計']
  s1headers.forEach((h, i) => {
    setCell(ws1, 3, i + 1, h, { fill: navy, font: { bold: true, size: 10, color: { argb: 'FFFFFFFF' } }, align: C })
  })
  ws1.getRow(3).height = 20

  // 列幅
  ;[16, 8, 8, 10, 8, 8, 10, 10, 10, 12].forEach((w, i) => { ws1.getColumn(i + 1).width = w })

  // データ行
  let totalLaborPay = 0, totalTransA = 0, totalTransB = 0, grandTotal = 0
  staffSummaries.forEach((s, idx) => {
    const row = idx + 4
    const bg  = idx % 2 === 0 ? 'FFFFFFFF' : gray
    setCell(ws1, row, 1, s.staff.name,       { fill: bg, font: { bold: true, size: 10 }, align: L })
    setCell(ws1, row, 2, s.staff.employment_type === 'contract' ? '業務委託' : 'パートタイムワーカー・アルバイト', { fill: bg, font: { size: 9 }, align: C })
    setCell(ws1, row, 3, s.workDays,          { fill: bg, align: C })
    setCell(ws1, row, 4, toHHMM(s.workMins),  { fill: bg, align: C })
    setCell(ws1, row, 5, toHHMM(s.lateNightMins) || '—', { fill: bg, align: C })
    setCell(ws1, row, 6, s.staff.hourly_rate, { fill: bg, align: R, numFmt: '#,##0' })
    setCell(ws1, row, 7, s.laborPay,          { fill: bg, align: R, numFmt: '#,##0' })
    setCell(ws1, row, 8, s.transA,            { fill: bg, align: R, numFmt: '#,##0' })
    setCell(ws1, row, 9, s.transB,            { fill: bg, align: R, numFmt: '#,##0' })
    setCell(ws1, row,10, s.total,             { fill: gold, font: { bold: true }, align: R, numFmt: '#,##0' })
    ws1.getRow(row).height = 18
    totalLaborPay += s.laborPay; totalTransA += s.transA; totalTransB += s.transB; grandTotal += s.total
  })

  // 合計行
  const totRow = staffSummaries.length + 4
  const totCells = ['合計', '', '', '', '', '', totalLaborPay, totalTransA, totalTransB, grandTotal]
  totCells.forEach((v, i) => {
    setCell(ws1, totRow, i + 1, v, {
      fill: navy, font: { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 },
      align: i < 2 ? C : R, numFmt: i >= 6 ? '#,##0' : undefined
    })
  })
  ws1.getRow(totRow).height = 20

  // ===================================
  // シート②以降：スタッフ別詳細
  // ===================================
  for (const s of staffSummaries) {
    const ws = wb.addWorksheet(s.staff.name.replace(/[\[\]*?:/\\]/g, ''))
    ws.views = [{ state: 'frozen', xSplit: 0, ySplit: 4 }]

    // タイトル
    ws.mergeCells(1, 1, 1, 9)
    setCell(ws, 1, 1, `${s.staff.name}　勤務実績　${year}年${month}月`, {
      fill: navy, font: { bold: true, size: 12, color: { argb: 'FFFFFFFF' } }, align: C
    })
    ws.getRow(1).height = 24

    // スタッフ情報
    ws.mergeCells(2, 1, 2, 9)
    setCell(ws, 2, 1,
      `区分：${s.staff.employment_type === 'contract' ? '業務委託' : 'パートタイムワーカー・アルバイト'}　時給：${s.staff.hourly_rate.toLocaleString()}円`,
      { fill: blue, font: { size: 10 }, align: L }
    )
    ws.getRow(2).height = 16

    // ヘッダー
    const headers = ['日付','曜日','出勤','休憩開始','休憩終了','退勤','休憩','勤務時間','深夜','交通費(片)','交通費(往復)','備考']
    headers.forEach((h, i) => {
      setCell(ws, 3, i + 1, h, { fill: navy, font: { bold: true, size: 10, color: { argb: 'FFFFFFFF' } }, align: C })
    })
    ws.getRow(3).height = 18

    ws.getColumn(1).width  = 10
    ws.getColumn(2).width  = 5
    ws.getColumn(3).width  = 7
    ws.getColumn(4).width  = 9
    ws.getColumn(5).width  = 9
    ws.getColumn(6).width  = 7
    ws.getColumn(7).width  = 7
    ws.getColumn(8).width  = 9
    ws.getColumn(9).width  = 7
    ws.getColumn(10).width = 10
    ws.getColumn(11).width = 10
    ws.getColumn(12).width = 16

    // 日付行
    let totalWorkMins = 0, totalLateNight = 0, tA = 0, tB = 0, wDays = 0
    for (let d = 1; d <= daysInMonth; d++) {
      const row  = d + 3
      const date = new Date(year, month - 1, d)
      const dow  = date.getDay()
      const isSat = dow === 6, isSun = dow === 0
      const bg = isSun ? sunC : isSat ? satC : 'FFFFFFFF'
      const dowColor = isSun ? 'FFB71C1C' : isSat ? 'FF1565C0' : 'FF000000'

      const dateStr = `${month}/${d}`
      setCell(ws, row, 1, dateStr, { fill: bg, font: { size: 10, color: { argb: dowColor } }, align: C })
      setCell(ws, row, 2, dayNames[dow], { fill: bg, font: { size: 10, color: { argb: dowColor } }, align: C })

      const r = s.byDay[d]
      if (r) {
        const ci = r.clock_in  ? new Date(r.clock_in)  : null
        const co = r.clock_out ? new Date(r.clock_out) : null
        const brk = calcBreakMins(r)
        const late = calcLateNightMins(r)
        const gross = (ci && co) ? (co - ci) / 60000 : 0
        const work  = Math.max(0, gross - brk)

        if (co) { wDays++; totalWorkMins += work; totalLateNight += late; tA += r.transportation_fee||0; tB += r.transportation_round_trip||0 }

        const fmt = t => `${String(t.getHours()).padStart(2,'0')}:${String(t.getMinutes()).padStart(2,'0')}`
        const bs = r.break_start ? new Date(r.break_start) : null
        const be = r.break_end   ? new Date(r.break_end)   : null
        setCell(ws, row,  3, ci ? fmt(ci) : '',           { fill: bg, align: C })
        setCell(ws, row,  4, bs ? fmt(bs) : '—',          { fill: bg, align: C })
        setCell(ws, row,  5, be ? fmt(be) : '—',          { fill: bg, align: C })
        setCell(ws, row,  6, co ? fmt(co) : '出勤中',     { fill: bg, align: C, font: co ? {} : { color: { argb: 'FFE53935' } } })
        setCell(ws, row,  7, brk  ? toHHMM(brk)  : '—',  { fill: bg, align: C })
        setCell(ws, row,  8, co   ? toHHMM(work)  : '—',  { fill: bg, align: C, font: { bold: !!co } })
        setCell(ws, row,  9, late ? toHHMM(late)  : '—',  { fill: bg, align: C })
        setCell(ws, row, 10, r.transportation_fee || 0,        { fill: bg, align: R, numFmt: '#,##0' })
        setCell(ws, row, 11, r.transportation_round_trip || 0, { fill: bg, align: R, numFmt: '#,##0' })
        setCell(ws, row, 12, r.note || '', { fill: bg, align: L })
      } else {
        for (let c = 3; c <= 12; c++) setCell(ws, row, c, '', { fill: bg, align: C })
      }
      ws.getRow(row).height = 16
    }

    // 合計行
    const totR = daysInMonth + 4
    const laborP = Math.round(s.staff.hourly_rate * totalWorkMins / 60)
    const totals = [`出勤 ${wDays}日`, '', '', '', '', '', toHHMM(totalWorkMins), toHHMM(totalLateNight)||'—', '', tA, tB, '']
    totals.forEach((v, i) => {
      setCell(ws, totR, i + 1, v, {
        fill: gold, font: { bold: true, size: 10 }, align: i >= 9 ? R : C,
        numFmt: i >= 9 ? '#,##0' : undefined, border: { top: med, left: thin, bottom: thin, right: thin }
      })
    })

    // 給与集計（右下に）
    const payR = totR + 2
    ;[
      [1, '時給', s.staff.hourly_rate, '#,##0'],
      [1, '労働報酬', laborP, '#,##0'],
      [1, '交通費(片道)', tA, '#,##0'],
      [1, '交通費(往復)', tB, '#,##0'],
      [1, '支払合計', laborP + tA + tB, '#,##0'],
    ].forEach(([_, label, val, fmt], i) => {
      setCell(ws, payR + i, 7, label, { fill: blue, font: { bold: true, size: 10 }, align: R })
      setCell(ws, payR + i, 8, val,   { fill: i === 4 ? gold : 'FFFFFFFF', font: { bold: i === 4, size: 10 }, align: R, numFmt: fmt })
    })
    ws.getRow(totR).height = 18
  }

  // ===== 支払明細シート（スタッフ別） =====
  for (const s of staffSummaries) {
    const ws = wb.addWorksheet(`支払明細_${s.staff.name.replace(/[\[\]*?:/\\]/g, '')}`)
    const laborP = Math.round(s.staff.hourly_rate * s.workMins / 60)
    const total  = laborP + s.transA + s.transB

    // 列幅
    ws.getColumn(1).width = 18
    ws.getColumn(2).width = 18

    // タイトル
    ws.mergeCells(1, 1, 1, 2)
    setCell(ws, 1, 1, `${s.staff.name}様　${year}年${month}月分　労働報酬`, {
      fill: navy, font: { bold: true, size: 13, color: { argb: 'FFFFFFFF' } }, align: C
    })
    ws.getRow(1).height = 28

    // 空行
    ws.getRow(2).height = 8

    // 明細行
    const rows = [
      ['出勤日数',   `${s.workDays}日`],
      ['勤務時間',   toHHMM(s.workMins)],
      ['時給',       s.staff.hourly_rate],
      ['労働報酬',   laborP],
      ['交通費（片道）', s.transA],
      ['交通費（往復）', s.transB],
      ['お支払合計', total],
    ]

    rows.forEach(([label, val], i) => {
      const row   = i + 3
      const isTotal = label === 'お支払合計'
      const bg    = isTotal ? gold : i % 2 === 0 ? 'FFFFFFFF' : gray
      const font  = { bold: isTotal, size: isTotal ? 12 : 11 }
      setCell(ws, row, 1, label, { fill: blue, font: { ...font, bold: true }, align: L })
      setCell(ws, row, 2, val,   {
        fill: bg, font, align: R,
        numFmt: typeof val === 'number' ? '#,##0' : undefined
      })
      ws.getRow(row).height = isTotal ? 24 : 20
    })

    // 区切り線（合計行の上）
    const totRow = rows.length + 2
    ws.getCell(totRow, 1).border = { ...bdr, top: med }
    ws.getCell(totRow, 2).border = { ...bdr, top: med }
  }

  // ===== レスポンス =====
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`勤務実績表_${year}年${month}月.xlsx`)}`)
  await wb.xlsx.write(res)
  res.end()
})

// ============ 静的ファイル配信 ============
const distPath = path.join(__dirname, 'dist')
app.use(express.static(distPath, {
  index: false,
  setHeaders: (res, filePath) => {
    // Viteが生成するファイル名にはハッシュが含まれるため長期キャッシュ可能
    if (/\.[a-f0-9]{8,}\.(js|css)$/.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    } else {
      res.setHeader('Cache-Control', 'no-cache')
    }
  },
}))
app.get(/.*/, (req, res) => {
  res.setHeader('Cache-Control', 'no-cache')
  res.sendFile(path.join(distPath, 'index.html'))
})

// ============ 起動 ============
initDB()
  .then(() => {
    app.listen(PORT, () => console.log(`Themis running on port ${PORT}`))
  })
  .catch(err => {
    console.error('DB init error:', err)
    process.exit(1)
  })
