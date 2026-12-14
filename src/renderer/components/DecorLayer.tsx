import { useThemeStore } from '../store/theme.store'

/**
 * 全屏背景装饰层。
 * 只用矢量/CSS 画抽象形状，不用位图：跟着主题走、不糊、能打包。
 * 默认主题不画，保持原样。
 */
export default function DecorLayer() {
  const theme = useThemeStore((s) => s.theme)
  if (theme === 'default') return null

  return (
    <div className={`decor-layer d-${theme}`} aria-hidden="true">
      {theme === 'xuanzhi' && (
        <>
          <svg className="d-hills" viewBox="0 0 1200 260" preserveAspectRatio="none">
            <path
              d="M0 152 C 120 96 210 134 320 110 C 430 86 520 140 640 128 C 760 116 860 76 980 102 C 1080 124 1140 110 1200 98 L1200 260 L0 260 Z"
              fill="var(--text-muted)"
              opacity="0.13"
            />
            <path
              d="M0 198 C 140 160 240 192 360 174 C 480 156 560 198 700 186 C 840 174 940 142 1060 166 C 1130 180 1170 174 1200 168 L1200 260 L0 260 Z"
              fill="var(--text-muted)"
              opacity="0.09"
            />
          </svg>
          <svg className="d-seal" viewBox="0 0 56 72">
            <rect
              x="1.5"
              y="1.5"
              width="53"
              height="69"
              rx="5"
              fill="none"
              stroke="var(--primary)"
              strokeWidth="2.5"
              opacity="0.42"
            />
            <text
              x="28"
              y="31"
              textAnchor="middle"
              fontSize="23"
              fill="var(--primary)"
              opacity="0.5"
              fontFamily="serif"
            >
              亿
            </text>
            <text
              x="28"
              y="60"
              textAnchor="middle"
              fontSize="23"
              fill="var(--primary)"
              opacity="0.5"
              fontFamily="serif"
            >
              嘉
            </text>
          </svg>
        </>
      )}

      {theme === 'zhuying' && (
        <svg className="d-bamboo" viewBox="0 0 340 420">
          <g
            stroke="var(--primary)"
            strokeWidth="3"
            fill="none"
            strokeLinecap="round"
            opacity="0.16"
          >
            <path d="M302 420 C 290 330 284 248 294 168" />
            <path d="M292 262 C 268 252 250 240 236 226" />
            <path d="M296 198 C 318 188 330 174 336 156" />
          </g>
          <g fill="var(--primary)" opacity="0.12">
            <ellipse cx="286" cy="118" rx="8" ry="42" transform="rotate(18 286 118)" />
            <ellipse cx="248" cy="150" rx="7" ry="34" transform="rotate(-38 248 150)" />
            <ellipse cx="318" cy="94" rx="7" ry="32" transform="rotate(52 318 94)" />
            <ellipse cx="226" cy="224" rx="6" ry="28" transform="rotate(-58 226 224)" />
            <ellipse cx="330" cy="166" rx="6" ry="26" transform="rotate(64 330 166)" />
            <ellipse cx="260" cy="250" rx="6" ry="24" transform="rotate(-24 260 250)" />
          </g>
        </svg>
      )}
    </div>
  )
}