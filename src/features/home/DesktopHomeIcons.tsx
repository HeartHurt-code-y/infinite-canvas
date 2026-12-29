import { useId, type CSSProperties, type SVGProps } from "react";

interface IconProps extends SVGProps<SVGSVGElement> {
  readonly size?: number;
}

export function HomeShellIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M14.63 8.17c0-.65-.01-.88-.06-1.08q-.09-.3-.26-.54a5 5 0 0 0-.8-.73l-2.59-2.11q-.6-.5-.93-.74a2 2 0 0 0-.53-.28q-.46-.13-.92 0-.2.04-.53.28c-.24.16-.52.4-.93.74l-2.6 2.11c-.5.42-.67.56-.8.73q-.16.25-.25.54c-.05.2-.05.43-.05 1.08v3.89q0 .93.02 1.43c.02.5.08.53.16.68q.25.49.74.74c.14.07.34.13.68.15q.5.04 1.43.03h5.18c.64 0 1.08 0 1.43-.03s.54-.08.68-.15q.49-.25.74-.74c.08-.15.13-.34.16-.68q.03-.5.03-1.43zm-2.44 3.92a.56.56 0 1 1 0 1.13H5.8a.56.56 0 0 1 0-1.13zm3.56-.03q0 .92-.03 1.52c-.04.4-.1.77-.28 1.1q-.42.81-1.23 1.23-.49.24-1.1.27-.6.05-1.52.04H6.4q-.92.01-1.52-.04-.61-.03-1.1-.27-.81-.42-1.23-1.23-.24-.5-.28-1.1t-.03-1.52V8.17c0-.6 0-1 .1-1.37q.13-.5.42-.9c.23-.32.55-.57 1-.95l2.6-2.12q.59-.49 1-.78.41-.31.87-.44.76-.22 1.52 0 .46.13.87.44.41.3 1 .78l2.6 2.12c.45.38.77.63 1 .95q.29.4.42.9c.1.38.1.78.1 1.37z"
        fill="currentColor"
        fillOpacity=".9"
      />
    </svg>
  );
}

export function HomeShellFilledIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M10.78 2.14a2.8 2.8 0 0 0-3.56 0L3.28 5.36a2.8 2.8 0 0 0-1.03 2.17v5.88a2.8 2.8 0 0 0 2.81 2.8h7.88a2.8 2.8 0 0 0 2.81-2.8V7.53a2.8 2.8 0 0 0-1.03-2.17zm-4.97 9.95a.56.56 0 1 0 0 1.13h6.38a.56.56 0 0 0 0-1.13z"
        fill="currentColor"
        fillOpacity=".9"
      />
    </svg>
  );
}

export function ProjectsNavIcon({ size = 20, filled = false, ...props }: IconProps & { readonly filled?: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d={
          filled
            ? "M14.37 7.5a2.06 2.06 0 0 1 2 2.59l-.95 3.56a2.8 2.8 0 0 1-2.72 2.1H5.3a2.8 2.8 0 0 1-2.72-2.1l-.94-3.56a2.06 2.06 0 0 1 2-2.59zm.07-2.62a.56.56 0 1 1 0 1.12H3.56a.56.56 0 0 1 0-1.12zm-1.5-2.63a.56.56 0 1 1 0 1.13H5.06a.56.56 0 0 1 0-1.13z"
            : "M14.37 7.5a2.06 2.06 0 0 1 2 2.59l-.95 3.56a2.8 2.8 0 0 1-2.72 2.1H5.3a2.8 2.8 0 0 1-2.72-2.1l-.94-3.56a2.06 2.06 0 0 1 2-2.59zM3.63 8.63a.94.94 0 0 0-.9 1.17l.93 3.57c.2.74.87 1.26 1.64 1.26h7.4c.77 0 1.44-.52 1.63-1.26l.94-3.57a.94.94 0 0 0-.9-1.18zm10.8-3.76a.56.56 0 1 1 0 1.13H3.57a.56.56 0 0 1 0-1.12zm-1.5-2.62a.56.56 0 1 1 0 1.13H5.07a.56.56 0 0 1 0-1.13z"
        }
        fill="currentColor"
        fillOpacity=".9"
      />
    </svg>
  );
}

export function AssetsNavIcon({ size = 20, filled = false, ...props }: IconProps & { readonly filled?: boolean }) {
  if (filled) {
    return (
      <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M2.25 4.31c0-1.14.92-2.06 2.06-2.06h6.38c.94 0 1.74.63 1.98 1.5h1.02c1.14 0 2.06.92 2.06 2.06v1.82c.44.2.75.66.75 1.18v4.13a2.8 2.8 0 0 1-2.81 2.81H4.3a2.8 2.8 0 0 1-2.81-2.81V6.56c0-.52.3-.97.75-1.18zm1.13.94h2.25c.75 0 1.46.3 1.99.82l.93.94c.32.31.75.49 1.2.49h1.88V4.31a.94.94 0 0 0-.94-.93H4.3a.94.94 0 0 0-.93.93zm9.37 2.25h1.88V5.81a.94.94 0 0 0-.94-.93h-.94z"
          fill="currentColor"
          fillOpacity=".9"
        />
      </svg>
    );
  }
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M22.75 9.04c0-.8-.65-1.46-1.46-1.46h-1.46v4.09h2.92zM4.08 20.13a2.6 2.6 0 0 0 2.63 2.62h14.58a2.6 2.6 0 0 0 2.63-2.62V13.7a.3.3 0 0 0-.3-.3h-8.46a4.4 4.4 0 0 1-3.1-1.28l-1.44-1.44c-.5-.5-1.16-.77-1.86-.77H4.38a.3.3 0 0 0-.3.29zm20.42-8.27a2 2 0 0 1 1.17 1.85v6.41a4.37 4.37 0 0 1-4.38 4.38H6.71a4.37 4.37 0 0 1-4.38-4.37V10.2c0-.82.48-1.52 1.17-1.85V6.71A3.2 3.2 0 0 1 6.7 3.5h9.93c1.46 0 2.7.99 3.08 2.33h1.58a3.2 3.2 0 0 1 3.21 3.21zM5.25 8.16h3.5c1.17 0 2.28.47 3.1 1.29l1.45 1.45c.5.49 1.16.77 1.86.77h2.92V6.7c0-.8-.65-1.46-1.45-1.46H6.7c-.8 0-1.46.65-1.46 1.46z"
        fill="currentColor"
      />
    </svg>
  );
}

export function ConsoleNavIcon({ size = 20, filled = false, ...props }: IconProps & { readonly filled?: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        fillRule={filled ? "evenodd" : undefined}
        clipRule={filled ? "evenodd" : undefined}
        d={
          filled
            ? "M2.25 5.06a2.8 2.8 0 0 1 2.81-2.81h7.88a2.8 2.8 0 0 1 2.81 2.81v7.88a2.8 2.8 0 0 1-2.81 2.81H5.06a2.8 2.8 0 0 1-2.81-2.81zm2.79.35a.56.56 0 0 1 .8 0l1.3 1.32c.23.22.23.57 0 .8l-1.3 1.3a.56.56 0 0 1-.8-.79l.91-.91-.91-.92a.56.56 0 0 1 0-.8m3.02 2.47a.56.56 0 0 0 0 1.12h1.5a.56.56 0 0 0 0-1.12z"
            : "M14.63 5.06c0-.93-.76-1.68-1.7-1.68H5.07c-.93 0-1.68.75-1.68 1.68v7.88c0 .93.75 1.69 1.68 1.69h7.88a1.7 1.7 0 0 0 1.69-1.7zm-9.59.35a.56.56 0 0 1 .8 0l1.3 1.32c.23.22.23.57 0 .8l-1.3 1.3a.56.56 0 1 1-.8-.79l.91-.91-.91-.92a.56.56 0 0 1 0-.8m4.52 2.47a.56.56 0 0 1 0 1.12h-1.5a.56.56 0 0 1 0-1.12zm6.19 5.06a2.8 2.8 0 0 1-2.81 2.81H5.06a2.8 2.8 0 0 1-2.81-2.81V5.06a2.8 2.8 0 0 1 2.81-2.81h7.88a2.8 2.8 0 0 1 2.81 2.81z"
        }
        fill="currentColor"
        fillOpacity=".9"
      />
    </svg>
  );
}

export function HomeHeroPlusIcon({ width = 19.17, height = 19.17, ...props }: SVGProps<SVGSVGElement>) {
  const clipId = useId();
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={width} height={height} fill="none" viewBox="0 0 19.167 19.167" aria-hidden="true" focusable="false" {...props}>
      <g clipPath={`url(#${clipId})`}>
        <path
          fill="currentColor"
          d="M8.328 17.91v-7.075H1.244a1.252 1.252 0 0 1 0-2.504h7.084V1.247a1.252 1.252 0 0 1 2.504 0v7.084h7.075a1.252 1.252 0 0 1 0 2.504h-7.075v7.075a1.251 1.251 0 1 1-2.504 0"
        />
      </g>
      <defs>
        <clipPath id={clipId}>
          <path fill="currentColor" d="M0 0h19.167v19.167H0z" />
        </clipPath>
      </defs>
    </svg>
  );
}

export function DesktopHomeImportFolderIcon(props: SVGProps<SVGSVGElement>) {
  const id = useId();
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="88" height="54" viewBox="0 0 88 54" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M17.0941 9.98345V35.4237C17.0941 37.7321 17.0941 38.8863 17.5434 39.768C17.9385 40.5435 18.5691 41.1741 19.3446 41.5693C20.2263 42.0185 21.3805 42.0185 23.6889 42.0185H64.3109C66.6193 42.0185 67.7735 42.0185 68.6552 41.5693C69.4307 41.1741 70.0613 40.5435 70.4564 39.768C70.9057 38.8863 70.9057 37.7321 70.9057 35.4237V14.2197C70.9057 11.9113 70.9057 10.7571 70.4564 9.87541C70.0613 9.09985 69.4307 8.46931 68.6552 8.07414C67.7735 7.6249 66.6193 7.6249 64.3109 7.6249H42.0249C40.7941 7.6249 39.2198 7.51041 37.6742 6.33686C36.1285 5.16331 37.4452 6.16512 35.8137 4.9057C34.1821 3.64628 33.3501 3.38867 31.9209 3.38867H23.6889C21.3805 3.38867 20.2263 3.38867 19.3446 3.83791C18.5691 4.23308 17.9385 4.86362 17.5434 5.63918C17.0941 6.52087 17.0941 7.67506 17.0941 9.98345Z"
        fill="#8F8F8F"
      />
      <g filter={`url(#${id}-0)`}>
        <g filter={`url(#${id}-1)`}>
          <path
            d="M14.7689 27.84C14.4037 24.2609 14.2211 22.4713 14.8062 21.0877C15.3202 19.8723 16.2291 18.8659 17.386 18.2313C18.7031 17.5088 20.502 17.5088 24.0997 17.5088H63.9005C67.4982 17.5088 69.2971 17.5088 70.6142 18.2313C71.7711 18.8659 72.68 19.8723 73.1939 21.0877C73.779 22.4713 73.5965 24.2609 73.2313 27.84L71.7632 42.2301C71.4594 45.2078 71.3075 46.6967 70.6296 47.8213C70.0326 48.8119 69.1559 49.6038 68.1098 50.0972C66.9221 50.6574 65.4255 50.6574 62.4324 50.6574H25.5678C22.5746 50.6574 21.078 50.6574 19.8904 50.0972C18.8443 49.6038 17.9676 48.8119 17.3705 47.8213C16.6927 46.6967 16.5408 45.2078 16.237 42.2301L14.7689 27.84Z"
            fill={`url(#${id}-2)`}
          />
        </g>
      </g>
      <defs>
        <filter id={`${id}-0`} x="11.1725" y="6.98774" width="65.6552" height="46.112" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha" />
          <feOffset dy="-0.81417" />
          <feGaussianBlur stdDeviation="1.62834" />
          <feComposite in2="hardAlpha" operator="out" />
          <feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.1 0" />
          <feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow" />
          <feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow" result="shape" />
        </filter>
        <filter id={`${id}-1`} x="10.7654" y="12.9291" width="66.4694" height="40.476" filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha" />
          <feOffset dy="-0.915941" />
          <feGaussianBlur stdDeviation="1.83188" />
          <feComposite in2="hardAlpha" operator="out" />
          <feColorMatrix type="matrix" values="0 0 0 0 0.35 0 0 0 0 0.35 0 0 0 0 0.35 0 0 0 0.3 0" />
          <feBlend mode="multiply" in2="BackgroundImageFix" result="effect1_dropShadow" />
          <feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow" result="shape" />
          <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha" />
          <feOffset dy="-1.83188" />
          <feGaussianBlur stdDeviation="3.66376" />
          <feComposite in2="hardAlpha" operator="arithmetic" k2="-1" k3="1" />
          <feColorMatrix type="matrix" values="0 0 0 0 0.3 0 0 0 0 0.3 0 0 0 0 0.3 0 0 0 0.2 0" />
          <feBlend mode="multiply" in2="shape" result="effect2_innerShadow" />
          <feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha" />
          <feOffset dy="0.343478" />
          <feGaussianBlur stdDeviation="0.171739" />
          <feComposite in2="hardAlpha" operator="arithmetic" k2="-1" k3="1" />
          <feColorMatrix type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.2 0" />
          <feBlend mode="normal" in2="effect2_innerShadow" result="effect3_innerShadow" />
        </filter>
        <linearGradient id={`${id}-2`} x1="44.0001" y1="17.5088" x2="44.0001" y2="50.6574" gradientUnits="userSpaceOnUse">
          <stop stopColor="#CCCCCC" />
          <stop offset="1" stopColor="#ADADAD" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function HeroCard1GlowA({ style, className }: { readonly style?: CSSProperties; readonly className?: string }) {
  const id = useId();
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={930} height={473} fill="none" viewBox="0 0 930 473" aria-hidden="true" focusable="false" className={className} style={style}>
      <g filter={`url(#${id}-a)`}>
        <path
          fill={`url(#${id}-b)`}
          d="M478.451 153.564c-163.883-62.796-238.932-42.885-358.399 107.213 8.68 7.658 103.538 33.083 413.537 73.518 387.499 50.543 252.716-10.722 257.311-90.366s-148.567-27.569-312.449-90.365"
        />
      </g>
      <defs>
        <linearGradient id={`${id}-b`} x1={-586.022} x2={671.434} y1={643.681} y2={196.449} gradientUnits="userSpaceOnUse">
          <stop offset={0.4} stopColor="#fff" stopOpacity={0} />
          <stop offset={0.443} stopColor="#fff" stopOpacity={0.011} />
          <stop offset={0.486} stopColor="#fff" stopOpacity={0.021} />
          <stop offset={0.529} stopColor="#fff" stopOpacity={0.032} />
          <stop offset={0.571} stopColor="#fff" stopOpacity={0.043} />
          <stop offset={0.614} stopColor="#fff" stopOpacity={0.054} />
          <stop offset={0.657} stopColor="#fff" stopOpacity={0.064} />
          <stop offset={0.7} stopColor="#fff" stopOpacity={0.075} />
          <stop offset={0.743} stopColor="#fff" stopOpacity={0.086} />
          <stop offset={0.786} stopColor="#fff" stopOpacity={0.096} />
          <stop offset={0.829} stopColor="#fff" stopOpacity={0.107} />
          <stop offset={0.871} stopColor="#fff" stopOpacity={0.118} />
          <stop offset={0.914} stopColor="#fff" stopOpacity={0.129} />
          <stop offset={0.957} stopColor="#fff" stopOpacity={0.139} />
          <stop offset={1} stopColor="#fff" stopOpacity={0.15} />
        </linearGradient>
        <filter id={`${id}-a`} width={930} height={472.752} x={0} y={0} colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse">
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={60} />
        </filter>
      </defs>
    </svg>
  );
}

export function HeroCard1GlowB({ style, className }: { readonly style?: CSSProperties; readonly className?: string }) {
  const id = useId();
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={931} height={429} fill="none" viewBox="0 0 931 429" aria-hidden="true" focusable="false" className={className} style={style}>
      <g filter={`url(#${id}-a)`}>
        <path
          fill={`url(#${id}-b)`}
          d="M477.782 131.015c172.611-32.047 242.829 1.154 333.125 170.485-9.927 5.959-107.856 13.763-420.152-2.693-390.37-20.571-246.665-56.39-236.738-135.574 9.927-79.183 151.154-.171 323.765-32.218"
        />
      </g>
      <defs>
        <linearGradient id={`${id}-b`} x1={1436.05} x2={280.155} y1={806.264} y2={138.196} gradientUnits="userSpaceOnUse">
          <stop offset={0.4} stopColor="#fff" stopOpacity={0} />
          <stop offset={0.443} stopColor="#fff" stopOpacity={0.011} />
          <stop offset={0.486} stopColor="#fff" stopOpacity={0.021} />
          <stop offset={0.529} stopColor="#fff" stopOpacity={0.032} />
          <stop offset={0.571} stopColor="#fff" stopOpacity={0.043} />
          <stop offset={0.614} stopColor="#fff" stopOpacity={0.054} />
          <stop offset={0.657} stopColor="#fff" stopOpacity={0.064} />
          <stop offset={0.7} stopColor="#fff" stopOpacity={0.075} />
          <stop offset={0.743} stopColor="#fff" stopOpacity={0.086} />
          <stop offset={0.786} stopColor="#fff" stopOpacity={0.096} />
          <stop offset={0.829} stopColor="#fff" stopOpacity={0.107} />
          <stop offset={0.871} stopColor="#fff" stopOpacity={0.118} />
          <stop offset={0.914} stopColor="#fff" stopOpacity={0.129} />
          <stop offset={0.957} stopColor="#fff" stopOpacity={0.139} />
          <stop offset={1} stopColor="#fff" stopOpacity={0.15} />
        </linearGradient>
        <filter id={`${id}-a`} width={931} height={428.756} x={0} y={0} colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse">
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={60} />
        </filter>
      </defs>
    </svg>
  );
}

export function HeroCard2GlowA({ style, className }: { readonly style?: CSSProperties; readonly className?: string }) {
  const id = useId();
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={728} height={405} fill="none" viewBox="0 0 728 405" aria-hidden="true" focusable="false" className={className} style={style}>
      <g filter={`url(#${id}-a)`}>
        <path
          fill={`url(#${id}-b)`}
          d="M373.514 143.705C257.591 99.285 204.505 113.37 120 219.542c6.139 5.417 73.238 23.402 292.517 52.003 274.098 35.752 178.76-7.584 182.01-63.92 3.25-56.337-105.09-19.501-221.013-63.92"
        />
      </g>
      <defs>
        <linearGradient id={`${id}-b`} x1={-379.445} x2={510.022} y1={490.391} y2={174.04} gradientUnits="userSpaceOnUse">
          <stop offset={0.4} stopColor="#fff" stopOpacity={0} />
          <stop offset={0.443} stopColor="#fff" stopOpacity={0.011} />
          <stop offset={0.486} stopColor="#fff" stopOpacity={0.021} />
          <stop offset={0.529} stopColor="#fff" stopOpacity={0.032} />
          <stop offset={0.571} stopColor="#fff" stopOpacity={0.043} />
          <stop offset={0.614} stopColor="#fff" stopOpacity={0.054} />
          <stop offset={0.657} stopColor="#fff" stopOpacity={0.064} />
          <stop offset={0.7} stopColor="#fff" stopOpacity={0.075} />
          <stop offset={0.743} stopColor="#fff" stopOpacity={0.086} />
          <stop offset={0.786} stopColor="#fff" stopOpacity={0.096} />
          <stop offset={0.829} stopColor="#fff" stopOpacity={0.107} />
          <stop offset={0.871} stopColor="#fff" stopOpacity={0.118} />
          <stop offset={0.914} stopColor="#fff" stopOpacity={0.129} />
          <stop offset={0.957} stopColor="#fff" stopOpacity={0.139} />
          <stop offset={1} stopColor="#fff" stopOpacity={0.15} />
        </linearGradient>
        <filter id={`${id}-a`} width={728} height={404.564} x={0} y={0} colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse">
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={60} />
        </filter>
      </defs>
    </svg>
  );
}

export function ComposerAddIcon({ size = 15, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M8.38 1c.14 0 .26.11.26.25v6.12h6.1c.15 0 .26.11.26.25v.76q-.02.24-.25.26H8.64v6.1c0 .15-.12.26-.26.26h-.76a.26.26 0 0 1-.26-.25V8.64h-6.1A.26.26 0 0 1 1 8.38v-.76c0-.14.11-.25.25-.25h6.11V1.25c0-.14.12-.25.26-.25z"
        fill="currentColor"
      />
    </svg>
  );
}

export function ComposerArrowUpIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M11.25 20V5.81l-4.72 4.72a.75.75 0 1 1-1.06-1.06l6-6 .06-.05a.75.75 0 0 1 1 .05l6 6a.75.75 0 1 1-1.06 1.06l-4.72-4.72V20a.75.75 0 0 1-1.5 0"
        fill="currentColor"
      />
    </svg>
  );
}

export function PresetFolderIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M2.25 4.875A1.875 1.875 0 0 1 4.125 3h2.76a1.5 1.5 0 0 1 1.132.515l.74.85c.142.163.348.26.566.26h4.552a1.875 1.875 0 0 1 1.875 1.875v6.625A1.875 1.875 0 0 1 13.875 15h-9.75a1.875 1.875 0 0 1-1.875-1.875z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PresetGlobeIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
      <circle cx="9" cy="9" r="6.5" stroke="currentColor" strokeWidth="1.35" />
      <ellipse cx="9" cy="9" rx="2.9" ry="6.5" stroke="currentColor" strokeWidth="1.25" />
      <path d="M2.75 9h12.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

export function PresetFeishuIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="6 8 36 31" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        fill="#00D6B9"
        d="M24.386 24.204q.042-.04.085-.08.087-.08.166-.166l.113-.113.346-.341 2.002-1.978.501-.497q.143-.14.294-.274A11.596 11.596 0 0 1 29.8 19.34q.404-.24.828-.445a12 12 0 0 1 1.282-.525 5 5 0 0 1 .237-.076 19.8 19.8 0 0 0-3.748-7.52 1.8 1.8 0 0 0-1.41-.672H12.513c-.26 0-.37.336-.161.488a42.35 42.35 0 0 1 12 13.648c.01-.01.025-.02.034-.034"
      />
      <path
        fill="#3370FF"
        d="M18.646 36.948c7.476 0 13.988-4.127 17.386-10.222.118-.213.236-.43.345-.648-.17.331-.364.644-.568.937q-.114.157-.227.308a8 8 0 0 1-1.098 1.159q-.157.134-.322.26-.192.15-.392.28a8 8 0 0 1-.53.326q-.283.155-.573.289-.254.114-.516.208-.285.106-.577.184a8 8 0 0 1-2.248.284 9 9 0 0 1-.785-.047 6 6 0 0 1-.582-.085q-.255-.045-.512-.104c-.09-.024-.18-.043-.27-.067q-.374-.1-.742-.208c-.123-.038-.246-.07-.37-.109q-.278-.083-.548-.165l-.45-.142-.426-.142c-.094-.033-.194-.066-.288-.1-.119-.037-.232-.08-.35-.123a5 5 0 0 1-.251-.09q-.25-.088-.493-.18c-.094-.037-.189-.07-.284-.108-.127-.047-.255-.1-.378-.147-.133-.052-.27-.104-.402-.16-.085-.034-.175-.072-.26-.105-.11-.042-.213-.09-.322-.132-.08-.033-.166-.071-.246-.105l-.256-.113-.223-.1c-.066-.028-.137-.06-.203-.09-.07-.032-.137-.06-.208-.094l-.213-.1a7 7 0 0 0-.27-.122c-.095-.043-.184-.09-.279-.133a8 8 0 0 1-.298-.147 6 6 0 0 0-.256-.123 41.6 41.6 0 0 1-11.844-8.83.27.27 0 0 0-.469.185l.01 13.813c0 .601.298 1.169.8 1.5a19.77 19.77 0 0 0 10.987 3.308"
      />
      <path
        fill="#133C9A"
        d="M40.598 18.942a11.3 11.3 0 0 0-5.026-1.164c-1.07 0-2.11.147-3.09.426q-.171.05-.336.1c-.08.023-.16.052-.236.075a9 9 0 0 0-.469.17 13 13 0 0 0-.814.355q-.424.205-.828.445c-.274.161-.544.336-.8.52q-.275.199-.544.413c-.194.156-.378.317-.563.482-.1.09-.194.185-.293.275l-.502.492-2.007 1.983-.345.34-.114.114c-.056.057-.113.109-.165.166q-.042.04-.085.08-.064.063-.128.118l-.142.133a20 20 0 0 1-4.122 2.92q.135.064.27.123l.213.099c.066.033.137.061.208.095.066.028.137.061.204.09l.222.099.255.113q.123.053.247.104c.108.048.212.09.321.133.086.038.176.071.26.104.133.052.266.109.403.161.128.047.25.1.379.147.094.038.189.07.284.109.165.061.326.123.492.18.085.028.165.061.25.09l.35.122c.095.034.195.067.29.1l.425.142.45.142c.184.056.364.113.549.165.123.038.246.071.369.11.246.07.497.141.743.207q.135.037.27.067.255.062.51.104.292.05.583.085a8.725 8.725 0 0 0 1.49.028c.223-.014.44-.042.658-.075a7.8 7.8 0 0 0 1.462-.374 8.15 8.15 0 0 0 1.088-.502c.09-.052.185-.104.275-.16q.127-.08.256-.166.2-.136.392-.28.166-.126.322-.26a8 8 0 0 0 1.098-1.16q.114-.15.227-.307.307-.441.563-.932l.194-.388 1.751-3.488-.004.01a11.1 11.1 0 0 1 2.29-3.28"
      />
    </svg>
  );
}

export function PresetBurstIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
      <g stroke="currentColor" strokeWidth="1.35" strokeLinecap="round">
        <path d="M9 2.75v2.6M9 12.65v2.6M2.75 9h2.6M12.65 9h2.6M4.58 4.58l1.84 1.84M11.58 11.58l1.84 1.84M13.42 4.58l-1.84 1.84M6.42 11.58l-1.84 1.84" />
      </g>
    </svg>
  );
}

export function ProjectEmptyNodeIcon({ size = 32, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="m9.13 8.17.12.03 4.56 1.3c.73.21.84 1.2.17 1.57l-1.9 1.02-1 1.89a.85.85 0 0 1-1.58-.17L8.2 9.25a.85.85 0 0 1 .93-1.08M4.5 2C5.33 2 6 2.67 6 3.5v1C6 5.33 5.33 6 4.5 6v2.26a12 12 0 0 1 1.83-2.43A9 9 0 0 1 10 3.63V3.5c0-.83.67-1.5 1.5-1.5h1c.83 0 1.5.67 1.5 1.5v1c0 .83-.67 1.5-1.5 1.5h-1a1.5 1.5 0 0 1-1.49-1.3 8 8 0 0 0-2.98 1.84c-.85.85-1.6 1.96-2.35 3.5a1.5 1.5 0 0 1 1.15 1.46v1c0 .83-.67 1.5-1.5 1.5H3.5A1.5 1.5 0 0 1 2 12.5v-1c0-.83.67-1.5 1.5-1.5V6A1.5 1.5 0 0 1 2 4.5v-1C2 2.67 2.67 2 3.5 2zm5.86 11.19.87-1.61.07-.1q.11-.16.28-.25l1.6-.87-3.95-1.13zM3.5 11a.5.5 0 0 0-.5.5v1c0 .28.22.5.5.5h.83a.5.5 0 0 0 .5-.5v-1a.5.5 0 0 0-.5-.5zm0-8a.5.5 0 0 0-.5.5v1c0 .28.22.5.5.5h1a.5.5 0 0 0 .5-.5v-1a.5.5 0 0 0-.5-.5zm8 0a.5.5 0 0 0-.5.5v1c0 .28.22.5.5.5h1a.5.5 0 0 0 .5-.5v-1a.5.5 0 0 0-.5-.5z"
        fill="currentColor"
      />
    </svg>
  );
}

export function HomeSearchIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 20.5 20.91" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M9.04 0a9.04 9.04 0 0 1 6.86 14.92l4.6 4.58-1.42 1.41-4.64-4.63A9.04 9.04 0 1 1 9.04 0m0 2a7.04 7.04 0 1 0 0 14.08A7.04 7.04 0 0 0 9.04 2"
        fill="currentColor"
      />
    </svg>
  );
}

export function HomeCloseIcon({ size = 10, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 17.19 17.19" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M15.8.12a.4.4 0 0 1 .56 0l.7.7a.4.4 0 0 1 0 .57l-7.2 7.2 7.2 7.2a.4.4 0 0 1 0 .57l-.7.7a.4.4 0 0 1-.56 0l-7.2-7.2-7.2 7.2a.4.4 0 0 1-.57 0l-.71-.7a.4.4 0 0 1 0-.57l7.2-7.2-7.2-7.2a.4.4 0 0 1 0-.57l.7-.7a.4.4 0 0 1 .57 0l7.2 7.2z"
        fill="currentColor"
      />
    </svg>
  );
}

export function HomeMoreIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M2 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4m7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4m7 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4"
        fill="currentColor"
        transform="translate(0 6.2222) scale(0.888889)"
      />
    </svg>
  );
}

export function HomeStarOutlineIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 22.13 20.8" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M9.65.87a1.58 1.58 0 0 1 2.83 0l2.57 5.14 5.72.8c1.25.17 1.8 1.67.96 2.6l-4.03 4.56.72 5.02a1.58 1.58 0 0 1-2.3 1.62l-5.05-2.66L6 20.61l-.1.05A1.58 1.58 0 0 1 3.7 19l.73-5.02-4.02-4.55a1.58 1.58 0 0 1 .96-2.61l5.72-.8zm.62 6.84-4.88.68 3.43 3.9a1.58 1.58 0 0 1 .37 1.27l-.62 4.3 4.3-2.27a1.58 1.58 0 0 1 1.48 0l4.3 2.26-.62-4.29a1.58 1.58 0 0 1 .38-1.27l3.43-3.9-4.88-.68a1.58 1.58 0 0 1-1.2-.86L11.06 2.4 8.88 6.85a1.58 1.58 0 0 1-1.2.86"
        fill="currentColor"
      />
    </svg>
  );
}

export function HomeStarFilledIcon({ size = 14, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M9.06 1.33a1.18 1.18 0 0 0-2.12 0L5.49 4.34a.2.2 0 0 1-.13.1l-3.34.44a1.17 1.17 0 0 0-.65 2l2.43 2.3q.08.06.06.16l-.62 3.27c-.18.98.85 1.71 1.72 1.25l2.95-1.6a.2.2 0 0 1 .18 0l2.95 1.6c.87.46 1.9-.27 1.72-1.25l-.62-3.27q-.02-.1.06-.16l2.43-2.3a1.17 1.17 0 0 0-.65-2l-3.34-.44a.2.2 0 0 1-.13-.1z"
        fill="currentColor"
      />
    </svg>
  );
}
