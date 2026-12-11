import React, { useState, useEffect } from 'react'
import { useApp } from '../../contexts/AppContext.jsx'
import {
  getWorkMinutes, getEffectiveBreakMinutes, getAutoBreakMinutes,
  formatDate, formatTime, formatMinutes, isOverdueClockIn, toLocalInput, fromLocalInput,
} from '../../utils/calculations.js'

function BreakRequestForm({ record, onSubmit }) {
  const [minutes, setMinutes] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')

  if (!record.clockOut) return null

  const req = record.breakRequest

  if (req) {
    const statusLabel = { pending: '申請中', approved: '承認済', rejected: '却下' }
    const statusClass = { pending: 'status-pending', approved: 'status-approved', rejected: 'status-rejected' }
    return (
      <div className="break-request-status">
        <span className="label">休憩修正申請：</span>
        <span className={`status-badge ${statusClass[req.status]}`}>{statusLabel[req.status]}</span>
        <span className="req-detail"> {req.requestedBreakMinutes}分 / {req.reason}</span>
        {req.adminComment && <div className="admin-comment">管理者コメント：{req.adminComment}</div>}
      </div>
    )
  }

  function handleSubmit(e) {
    e.preventDefault()
    const m = parseInt(minutes)
    if (Number.isNaN(m) || m < 0 || m > 480) { setError('正しい時間（分）を入力してください（休憩なしの場合は0）'); return }
    if (!reason.trim()) { setError('理由を入力してください'); return }
    onSubmit(record.id, m, reason.trim())
    setMinutes('')
    setReason('')
    setError('')
  }

  return (
    <form className="break-request-form" onSubmit={handleSubmit}>
      <div className="form-row">
        <label>実際の休憩時間（分）</label>
        <input
          type="number" min="0" max="480"
          value={minutes}
          onChange={e => setMinutes(e.target.value)}
          placeholder="例：60"
          style={{ width: 80 }}
        />
        <label style={{ marginLeft: 16 }}>理由</label>
        <input
          type="text"
          value={reason}
          onChange={e => setReason(e.target.value)}
          placeholder="修正理由を入力"
          style={{ flex: 1 }}
        />
        <button type="submit" className="btn btn-sm btn-secondary">申請</button>
      </div>
      {error && <div className="error-msg">{error}</div>}
    </form>
  )
}

function ClockOutRequestForm({ record, onSubmit }) {
  const [time, setTime] = useState(toLocalInput(record.clockOut || record.clockIn))
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')

  const req = record.clockOutRequest

  if (req && req.status !== 'rejected') {
    const statusLabel = { pending: '申請中', approved: '承認済' }
    const statusClass = { pending: 'status-pending', approved: 'status-approved' }
    return (
      <div className="break-request-status">
        <span className="label">退勤時刻の修正申請：</span>
        <span className={`status-badge ${statusClass[req.status]}`}>{statusLabel[req.status]}</span>
        <span className="req-detail"> {formatDate(req.requestedTime)} {formatTime(req.requestedTime)} / {req.reason}</span>
      </div>
    )
  }

  function handleSubmit(e) {
    e.preventDefault()
    const iso = fromLocalInput(time)
    if (!iso) { setError('修正後の退勤時刻を入力してください'); return }
    if (new Date(iso) <= new Date(record.clockIn)) { setError('退勤時刻は出勤時刻より後にしてください'); return }
    if (new Date(iso) > new Date(Date.now() + 60000)) { setError('これから先の時刻は申請できません'); return }
    if (!reason.trim()) { setError('理由を入力してください'); return }
    onSubmit(record.id, iso, reason.trim())
    setReason('')
    setError('')
  }

  return (
    <form className="break-request-form" onSubmit={handleSubmit}>
      {req?.status === 'rejected' && (
        <div className="admin-comment">前回の申請は却下されました{req.adminComment ? `：${req.adminComment}` : ''}</div>
      )}
      <div className="form-row">
        <label>退勤時刻の修正</label>
        <input type="datetime-local" value={time} onChange={e => setTime(e.target.value)} />
        <label style={{ marginLeft: 16 }}>理由</label>
        <input
          type="text"
          value={reason}
          onChange={e => setReason(e.target.value)}
          placeholder="修正理由を入力"
          style={{ flex: 1 }}
        />
        <button type="submit" className="btn btn-sm btn-secondary">申請</button>
      </div>
      {error && <div className="error-msg">{error}</div>}
    </form>
  )
}

function ClockInRequestForm({ record, onSubmit }) {
  const [time, setTime] = useState(toLocalInput(record.clockIn))
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')

  const req = record.clockInRequest

  if (req && req.status !== 'rejected') {
    const statusLabel = { pending: '申請中', approved: '承認済' }
    const statusClass = { pending: 'status-pending', approved: 'status-approved' }
    return (
      <div className="break-request-status">
        <span className="label">出勤時刻の修正申請：</span>
        <span className={`status-badge ${statusClass[req.status]}`}>{statusLabel[req.status]}</span>
        <span className="req-detail"> {formatDate(req.requestedTime)} {formatTime(req.requestedTime)} / {req.reason}</span>
      </div>
    )
  }

  function handleSubmit(e) {
    e.preventDefault()
    const iso = fromLocalInput(time)
    if (!iso) { setError('修正後の出勤時刻を入力してください'); return }
    if (record.clockOut && new Date(iso) >= new Date(record.clockOut)) { setError('出勤時刻は退勤時刻より前にしてください'); return }
    if (new Date(iso) > new Date(Date.now() + 60000)) { setError('これから先の時刻は申請できません'); return }
    if (!reason.trim()) { setError('理由を入力してください'); return }
    onSubmit(record.id, iso, reason.trim())
    setReason('')
    setError('')
  }

  return (
    <form className="break-request-form" onSubmit={handleSubmit}>
      {req?.status === 'rejected' && (
        <div className="admin-comment">前回の申請は却下されました{req.adminComment ? `：${req.adminComment}` : ''}</div>
      )}
      <div className="form-row">
        <label>出勤時刻の修正</label>
        <input type="datetime-local" value={time} onChange={e => setTime(e.target.value)} />
        <label style={{ marginLeft: 16 }}>理由</label>
        <input
          type="text"
          value={reason}
          onChange={e => setReason(e.target.value)}
          placeholder="修正理由を入力"
          style={{ flex: 1 }}
        />
        <button type="submit" className="btn btn-sm btn-secondary">申請</button>
      </div>
      {error && <div className="error-msg">{error}</div>}
    </form>
  )
}

export default function StaffDashboard() {
  const { currentUser, staffList, logout, clockIn, clockOut, updateRecord, submitBreakRequest, submitClockOutRequest, submitClockInRequest, startBreak, endBreak, getActiveRecord, getStaffRecords } = useApp()
  const [now, setNow] = useState(new Date())
  const [selectedMonth, setSelectedMonth] = useState(() => {
    const d = new Date()
    return { year: d.getFullYear(), month: d.getMonth() + 1 }
  })

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])

  const staff = staffList.find(s => s.id === currentUser.id)
  if (!staff) return null

  const activeRecord = getActiveRecord(staff.id)
  const allRecords = getStaffRecords(staff.id)

  const monthRecords = allRecords
    .filter(r => {
      const d = new Date(r.clockIn)
      return d.getFullYear() === selectedMonth.year && d.getMonth() + 1 === selectedMonth.month
    })
    .sort((a, b) => new Date(b.clockIn) - new Date(a.clockIn))


  function handleClockIn() {
    if (!clockIn(staff.id)) alert('既に出勤中です')
  }

  function handleClockOut() {
    if (!clockOut(staff.id)) alert('出勤記録がありません')
  }

  // Generate month options (last 6 months)
  const monthOptions = []
  for (let i = 0; i < 6; i++) {
    const d = new Date()
    d.setMonth(d.getMonth() - i)
    monthOptions.push({ year: d.getFullYear(), month: d.getMonth() + 1 })
  }

  return (
    <div className="dashboard">
      <header className="dashboard-header">
        <div className="header-brand">
          <span className="brand-icon">⚖</span>
          <span className="brand-name">勤怠管理　Themis</span>
        </div>
        <div className="header-user">
          <span className="user-name">{staff.name}</span>
          <button className="btn btn-outline-sm" onClick={logout}>ログアウト</button>
        </div>
      </header>

      <main className="dashboard-main">
        {/* Clock widget */}
        <section className="clock-section">
          <div className="current-time">{now.toLocaleTimeString('ja-JP')}</div>
          <div className="current-date">{now.toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}</div>

          {activeRecord && isOverdueClockIn(activeRecord) && (
            <div className="overdue-warning">
              ⚠ {formatDate(activeRecord.clockIn)}の出勤から退勤の打刻がされていません。「退勤」を押したあと、下の勤怠履歴の「退勤時刻の修正」から実際の退勤時刻を申請してください。
            </div>
          )}

          <div className="clock-status">
            {activeRecord ? (
              <>
                {activeRecord.breakStart && !activeRecord.breakEnd ? (
                  <div className="status-clocked-in">
                    <span className="status-dot break" />
                    休憩中 &nbsp;
                    <span className="clock-since">{formatTime(activeRecord.breakStart)} より</span>
                  </div>
                ) : (
                  <div className="status-clocked-in">
                    <span className="status-dot active" />
                    出勤中 &nbsp;
                    <span className="clock-since">{formatTime(activeRecord.clockIn)} より</span>
                  </div>
                )}
                <div className="clock-buttons">
                  {activeRecord.breakStart && !activeRecord.breakEnd ? (
                    <button className="btn btn-clock btn-breakend" onClick={() => endBreak(staff.id)}>休憩終了</button>
                  ) : !activeRecord.breakStart ? (
                    <button className="btn btn-clock btn-breakstart" onClick={() => startBreak(staff.id)}>休憩開始</button>
                  ) : null}
                  <button className="btn btn-clock btn-clockout" onClick={handleClockOut}>退 勤</button>
                </div>
              </>
            ) : (
              <>
                <div className="status-clocked-out">
                  <span className="status-dot" />
                  未出勤
                </div>
                <button className="btn btn-clock btn-clockin" onClick={handleClockIn}>出 勤</button>
              </>
            )}
          </div>
        </section>

        {/* Monthly records */}
        <section className="records-section">
          <div className="section-header">
            <h2>勤怠履歴</h2>
            <select
              value={`${selectedMonth.year}-${selectedMonth.month}`}
              onChange={e => {
                const [y, m] = e.target.value.split('-')
                setSelectedMonth({ year: parseInt(y), month: parseInt(m) })
              }}
            >
              {monthOptions.map(o => (
                <option key={`${o.year}-${o.month}`} value={`${o.year}-${o.month}`}>
                  {o.year}年{o.month}月
                </option>
              ))}
            </select>
          </div>

          {monthRecords.length === 0 ? (
            <div className="empty-state">この月の勤怠記録はありません</div>
          ) : (
            <div className="records-table-wrap">
              <table className="records-table">
                <thead>
                  <tr>
                    <th>日付</th>
                    <th>出勤</th>
                    <th>退勤</th>
                    <th>休憩</th>
                    <th>勤務時間</th>
                    <th>片道交通費</th>
                    <th>往復交通費</th>
                    <th>備考</th>
                    <th>休憩申請</th>
                  </tr>
                </thead>
                <tbody>
                  {monthRecords.map(r => {
                    const workMins = getWorkMinutes(r)
                    const breakMins = getEffectiveBreakMinutes(r)
                    return (
                      <React.Fragment key={r.id}>
                        <tr>
                          <td>{formatDate(r.clockIn)}</td>
                          <td>{formatTime(r.clockIn)}</td>
                          <td>{r.clockOut ? formatTime(r.clockOut) : <span className="in-progress">出勤中</span>}</td>
                          <td>
                            {r.clockOut ? `${breakMins}分` : '-'}
                            {r.breakStart && r.breakEnd && (
                              <div style={{fontSize:'0.75em',color:'#666'}}>
                                {formatTime(r.breakStart)}〜{formatTime(r.breakEnd)}
                              </div>
                            )}
                          </td>
                          <td>{r.clockOut ? formatMinutes(workMins) : '-'}</td>
                          <td>
                            <input
                              type="number" min="0"
                              className="transport-input"
                              value={r.transportationFee || 0}
                              onChange={e => updateRecord(r.id, { transportationFee: parseInt(e.target.value) || 0 })}
                            />円
                          </td>
                          <td>
                            <input
                              type="number" min="0"
                              className="transport-input"
                              value={r.transportationRoundTrip || 0}
                              onChange={e => updateRecord(r.id, { transportationRoundTrip: parseInt(e.target.value) || 0 })}
                            />円
                          </td>
                          <td>
                            <input
                              type="text"
                              className="note-input"
                              value={r.note || ''}
                              onChange={e => updateRecord(r.id, { note: e.target.value })}
                              placeholder="備考"
                            />
                          </td>
                          <td>
                            {r.breakRequest ? (
                              <span className={`status-badge status-${r.breakRequest.status}`}>
                                {{ pending: '申請中', approved: '承認済', rejected: '却下' }[r.breakRequest.status]}
                              </span>
                            ) : r.clockOut ? '未申請' : '-'}
                          </td>
                        </tr>
                        <tr className="break-request-row">
                          <td colSpan="9">
                            <ClockInRequestForm key={`${r.id}-in-${r.clockInRequest?.status || 'none'}`} record={r} onSubmit={submitClockInRequest} />
                            {r.clockOut && (
                              <div style={{ marginTop: 8 }}>
                                <BreakRequestForm record={r} onSubmit={submitBreakRequest} />
                              </div>
                            )}
                            {(r.clockOut || isOverdueClockIn(r)) && (
                              <div style={{ marginTop: 8 }}>
                                <ClockOutRequestForm key={`${r.id}-${r.clockOutRequest?.status || 'none'}`} record={r} onSubmit={submitClockOutRequest} />
                              </div>
                            )}
                          </td>
                        </tr>
                      </React.Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
