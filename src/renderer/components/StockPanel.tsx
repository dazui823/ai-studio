export default function StockPanel() {
  return (
    <div className="qt-page">
      <div className="ent-head">
        <div>
          <h2>库存报表</h2>
          <p className="ent-sub">看手里还剩多少货、值多少钱，以及哪些放太久没动。</p>
        </div>
      </div>

      <div className="empty-card">
        <div className="empty-icon">📦</div>
        <h3>库存还没接数据</h3>
        <p>
          现在账面上只有进货和结算，没有「还剩多少」这个数。要做库存，得先定清楚怎么记：
        </p>
        <ul className="empty-list">
          <li>
            <b>只记盘点</b>：每个月数一次，录「品名 + 数量 + 单价」，系统算库存金额，不做日增减。
            省事，但月中看不见剩多少。
          </li>
          <li>
            <b>进货入库 + 用料出库</b>：每次进货加、每道菜按菜谱扣。准，但前提是菜品库先建好、小票能对上。
          </li>
          <li>
            <b>两者都要</b>：日常按出入库走，月底盘一次做校正，差的记成损耗。
          </li>
        </ul>
        <p className="empty-hint">
          这三条路工作量差挺多。你选哪条，我就按哪条做，别一次全上。
        </p>
      </div>
    </div>
  )
}