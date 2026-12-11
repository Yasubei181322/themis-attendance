import React, { useState } from 'react'
import { useApp } from '../../contexts/AppContext.jsx'
import { formatDate, formatTime, getAutoBreakMinutes } from '../../utils/calculations.js'

export default function BreakRequestManagement() {
  const {
    staffList, records,
    approveBreakRequest, rejectBreakRequest,
    approveClockOutRequest, rejectClockOutRequest,
    approveClockInRequest, rejectClockInRequest,
  } = useApp()
  const [rejectingKey, setRejectingKey] = useState(null)
  const [rejectComment, setRejectComment] = useState('')
  const [filterStatus, setFilterStatus] = useState('pending')

  const items = []
  records.forEach(r => {
    if (r.breakRequest) items.push({ kind: 'break', key: `${r.id}-break`, record: r, req: r.breakRequest })
    if (r.clockOutRequest) items.push({ kind: 'clockOut', key: `${r.id}-clockOut`, record: r, req: r.clockOutRequest })
    if (r.clockInRequest) items.push({ kind: 'clockIn', key: `${r.id}-clockIn`, record: r, req: r.clockInRequest })
  })

  const requestItems = items
    .filter(i => filterStatus === 'all' || i.req.status === filterStatus)
    .sort((a, b) => new Date(b.req.requestedAt) - new Date(a.req.requestedAt))

  const kindLabel = { break: '休憩の修正', clockOut: '退勤時刻の修正', clockIn: '出勤時刻の修正' }

  function handleApprove(item) {
    const name = staffList.find(s => s.id === item.record.staffId)?.name
    if (!confirm(`${name} の${kindLabel[item.kind]}申請を承認しますか？`)) return
    if (item.kind === 'break') approveBreakRequest(item.record.id)
    else if (item.kind === 'clockIn') approveClockInRequest(item.record.id)
    else approveClockOutRequest(item.record.id)
  }

  function handleReject(item) {
    if (!rejectComment.trim()) { alert('却下理由を入力してください'); return }
    if (item.kind === 'break') rejectBreakRequest(item.record.id, rejectComment.trim())
    else if (item.kind === 'clockIn') rejectClockInRequest(item.record.id, rejectComment.trim())
    else rejectClockOutRequest(item.record.id, rejectComment.trim())
    setRejectingKey(null)
    setRejectComment('')
  }

  const statusLabels = { pending: '申請中', approved: '承認済', rejected: '却下', all: '全て' }
  const statusCounts = {
    pending: items.filter(i => i.req.status === 'pending').length,
    approved: items.filter(i => i.req.status === 'approved').length,
    rejected: items.filter(i => i.req.status === 'rejected').length,
  }

  return (
    <div className="admin-section">
      <div className="section-header">
        <h2>申請管理（休憩・出勤時刻・退勤時刻の修正）</h2>
        <div className="filter-row">
          {['pending','approved','rejected','all'].map(s => (
            <button
              key={s}
              className={`btn btn-sm ${filterStatus === s ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setFilterStatus(s)}
            >
              {statusLabels[s]}
              {s !== 'all' && statusCounts[s] > 0 && <span className="badge">{statusCounts[s]}</span>}
            </button>
          ))}
        </div>
      </div>

      {requestItems.length === 0 ? (
        <div className="empty-state">該当する申請はありません</div>
      ) : (
        <table className="admin-table">
          <thead>
            <tr>
              <th>スタッフ</th>
              <th>勤務日</th>
              <th>種類</th>
              <th>現在の記録</th>
              <th>申請内容</th>
              <th>理由</th>
              <th>ステータス</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {requestItems.map(item => {
              const { record: r, req } = item
              const staff = staffList.find(s => s.id === r.staffId)
              const grossMins = r.clockOut ? (new Date(r.clockOut) - new Date(r.clockIn)) / 60000 : 0
              return (
                <React.Fragment key={item.key}>
                  <tr>
                    <td>{staff?.name || r.staffId}</td>
                    <td>{formatDate(r.clockIn)}</td>
                    <td>{kindLabel[item.kind]}</td>
                    <td>
                      出勤 {formatTime(r.clockIn)} 〜 退勤 {r.clockOut ? formatTime(r.clockOut) : '未打刻'}
                      {item.kind === 'break' && <div className="muted small">自動控除 {getAutoBreakMinutes(grossMins)}分</div>}
                    </td>
                    <td>
                      {item.kind === 'break'
                        ? <strong>休憩 {req.requestedBreakMinutes}分</strong>
                        : <strong>{item.kind === 'clockIn' ? '出勤' : '退勤'} {formatDate(req.requestedTime)} {formatTime(req.requestedTime)}</strong>}
                    </td>
                    <td className="note-cell">{req.reason}</td>
                    <td>
                      <span className={`status-badge status-${req.status}`}>
                        {{ pending: '申請中', approved: '承認済', rejected: '却下' }[req.status]}
                      </span>
                    </td>
                    <td>
                      {req.status === 'pending' && (
                        <>
                          <button className="btn btn-sm btn-approve" onClick={() => handleApprove(item)}>承認</button>
                          <button className="btn btn-sm btn-danger" onClick={() => { setRejectingKey(item.key); setRejectComment('') }}>却下</button>
                        </>
                      )}
                      {req.status === 'rejected' && req.adminComment && (
                        <span className="muted small">{req.adminComment}</span>
                      )}
                    </td>
                  </tr>
                  {rejectingKey === item.key && (
                    <tr className="reject-row">
                      <td colSpan="8">
                        <div className="reject-form">
                          <input
                            type="text"
                            placeholder="却下理由を入力してください"
                            value={rejectComment}
                            onChange={e => setRejectComment(e.target.value)}
                            style={{ flex: 1 }}
                          />
                          <button className="btn btn-sm btn-danger" onClick={() => handleReject(item)}>確定却下</button>
                          <button className="btn btn-sm btn-ghost" onClick={() => setRejectingKey(null)}>キャンセル</button>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}
