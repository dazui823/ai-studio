import { useEffect, useState } from 'react'
import type { RecipeItem } from '../../main/services/ledger.service'

export default function RecipeBook() {
  const [recipes, setRecipes] = useState<RecipeItem[]>([])

  useEffect(() => {
    void window.ledgerApi.get().then((d) => setRecipes(d.recipes))
  }, [])

  return (
    <div className="qt-page">
      <div className="ent-head">
        <div>
          <h2>菜单 / 菜品库</h2>
          <p className="ent-sub">
            一道菜一行：菜名、售价、用了哪些料各多少。有了这个，才能按小票算每道菜的真实成本。
          </p>
        </div>
      </div>

      {recipes.length === 0 ? (
        <div className="empty-card">
          <div className="empty-icon">🍽</div>
          <h3>菜品库还是空的</h3>
          <p>
            这一页要装的是菜谱：菜名、卖多少钱、配料几样、每样用几两几斤。
            配料单价会自动去「食材报价表」里取，所以先保证报价表是齐的。
          </p>
          <p className="empty-hint">
            下一步我可以做「菜谱录入」：一句话记一道菜，比如
            <code>红烧排骨 卖58 排骨500克 土豆200克 调料5%</code>，录完自动算出这道菜的成本和毛利。
          </p>
          <p className="empty-hint">要开始的话，跟我说一声「做菜谱录入」就行。</p>
        </div>
      ) : (
        <div className="ent-table-wrap">
          <div className="ent-stick-head">
            <table className="ent-table qt-table">
              <colgroup>
                <col style={{ width: 40 }} />
                <col style={{ width: 240 }} />
                <col style={{ width: 120 }} />
                <col style={{ width: 110 }} />
                <col style={{ width: 120 }} />
                <col />
              </colgroup>
              <thead>
                <tr>
                  <th>#</th>
                  <th>菜名</th>
                  <th>售价</th>
                  <th>配料</th>
                  <th>调料折算</th>
                  <th>状态</th>
                </tr>
              </thead>
            </table>
          </div>
          <table className="ent-table qt-table">
            <colgroup>
              <col style={{ width: 40 }} />
              <col style={{ width: 240 }} />
              <col style={{ width: 120 }} />
              <col style={{ width: 110 }} />
              <col style={{ width: 120 }} />
              <col />
            </colgroup>
            <tbody>
              {recipes.map((r, i) => (
                <tr key={r.id}>
                  <td className="qt-idx">{i + 1}</td>
                  <td className="pur-name">{r.name}</td>
                  <td className="pur-num">{r.price.toFixed(2)}</td>
                  <td className="pur-num">{r.lines.length} 样</td>
                  <td className="pur-num">{(r.extraRate * 100).toFixed(0)}%</td>
                  <td className="pur-note">已录入</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}