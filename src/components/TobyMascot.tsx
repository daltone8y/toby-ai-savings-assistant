interface TobyMascotProps {
  size?: number;
  className?: string;
  digging?: boolean;
}

export function TobyMascot({ size = 200, className = '', digging = false }: TobyMascotProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 240 240"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="Toby the savings detective dog"
    >
      {/* Ground / dirt mound when digging */}
      {digging && (
        <g>
          <ellipse cx="120" cy="210" rx="80" ry="14" fill="#78350f" opacity="0.3" />
          <path d="M60 205 Q70 190 80 195 Q90 185 100 195 Q110 188 120 195 Q130 186 140 195 Q150 188 160 195 Q170 190 180 205 Z" fill="#92400e" opacity="0.4" />
          {/* Flying dirt particles */}
          <circle cx="70" cy="180" r="3" fill="#92400e" opacity="0.6">
            <animate attributeName="cy" values="180;160;180" dur="1.2s" repeatCount="indefinite" />
            <animate attributeName="opacity" values="0.6;0;0.6" dur="1.2s" repeatCount="indefinite" />
          </circle>
          <circle cx="170" cy="175" r="2.5" fill="#92400e" opacity="0.5">
            <animate attributeName="cy" values="175;155;175" dur="1.4s" repeatCount="indefinite" />
            <animate attributeName="opacity" values="0.5;0;0.5" dur="1.4s" repeatCount="indefinite" />
          </circle>
          <circle cx="120" cy="168" r="2" fill="#92400e" opacity="0.5">
            <animate attributeName="cy" values="168;148;168" dur="1s" repeatCount="indefinite" />
            <animate attributeName="opacity" values="0.5;0;0.5" dur="1s" repeatCount="indefinite" />
          </circle>
        </g>
      )}

      {/* Body group — bobs gently */}
      <g
        style={
          digging
            ? { animation: 'toby-dig 0.5s ease-in-out infinite' }
            : { animation: 'toby-idle 3s ease-in-out infinite' }
        }
      >
        {/* Ears — left floppy, right slightly perked */}
        <path
          d="M62 95 Q42 88 38 110 Q36 132 52 140 Q62 138 68 122 Z"
          fill="#C8956B"
          stroke="#A87648"
          strokeWidth="2"
        />
        <path
          d="M62 95 Q50 98 48 114 Q47 128 56 132"
          stroke="#A87648"
          strokeWidth="1.5"
          fill="none"
          opacity="0.5"
        />
        <path
          d="M178 95 Q198 85 200 108 Q200 128 184 135 Q176 130 174 116 Z"
          fill="#C8956B"
          stroke="#A87648"
          strokeWidth="2"
        />
        <path
          d="M178 95 Q190 96 192 112 Q191 124 184 128"
          stroke="#A87648"
          strokeWidth="1.5"
          fill="none"
          opacity="0.5"
        />

        {/* Head — rounded */}
        <ellipse cx="120" cy="115" rx="62" ry="56" fill="#D4A574" stroke="#A87648" strokeWidth="2.5" />

        {/* Lighter muzzle area */}
        <ellipse cx="120" cy="135" rx="40" ry="30" fill="#F0DDB7" opacity="0.9" />

        {/* Detective hat — deerstalker style */}
        {/* Hat crown */}
        <path
          d="M70 88 Q72 62 120 58 Q168 62 170 88 Q168 92 160 90 L155 78 Q150 68 120 66 Q90 68 85 78 L80 90 Q72 92 70 88 Z"
          fill="#2D3748"
          stroke="#1A202C"
          strokeWidth="2"
        />
        {/* Hat top dome */}
        <path
          d="M85 78 Q90 52 120 50 Q150 52 155 78 Q150 70 120 68 Q90 70 85 78 Z"
          fill="#374151"
          stroke="#1A202C"
          strokeWidth="1.5"
        />
        {/* Hat center seam */}
        <path d="M120 50 L120 68" stroke="#1A202C" strokeWidth="1.5" />
        {/* Hat brim — left */}
        <path
          d="M70 88 Q55 85 48 92 Q46 96 52 97 Q60 94 72 92 Z"
          fill="#2D3748"
          stroke="#1A202C"
          strokeWidth="1.5"
        />
        {/* Hat brim — right */}
        <path
          d="M170 88 Q185 85 192 92 Q194 96 188 97 Q180 94 168 92 Z"
          fill="#2D3748"
          stroke="#1A202C"
          strokeWidth="1.5"
        />
        {/* Hat band — emerald accent */}
        <path
          d="M80 84 Q120 78 160 84 L158 88 Q120 82 82 88 Z"
          fill="#10b981"
          opacity="0.8"
        />

        {/* Eyes — big, friendly, shiny */}
        <ellipse cx="96" cy="112" rx="9" ry="10" fill="#1A202C" />
        <ellipse cx="144" cy="112" rx="9" ry="10" fill="#1A202C" />
        {/* Eye shine */}
        <circle cx="99" cy="109" r="3" fill="white" />
        <circle cx="147" cy="109" r="3" fill="white" />
        <circle cx="94" cy="114" r="1.5" fill="white" opacity="0.6" />
        <circle cx="142" cy="114" r="1.5" fill="white" opacity="0.6" />

        {/* Eyebrows — slightly raised, curious look */}
        <path d="M86 98 Q96 94 106 99" stroke="#8B6840" strokeWidth="2.5" fill="none" strokeLinecap="round" />
        <path d="M134 99 Q144 94 154 98" stroke="#8B6840" strokeWidth="2.5" fill="none" strokeLinecap="round" />

        {/* Nose — small and round */}
        <ellipse cx="120" cy="125" rx="7" ry="5" fill="#2D3748" />
        <circle cx="118" cy="123" r="2" fill="white" opacity="0.4" />

        {/* Mouth — friendly smile */}
        <path
          d="M120 130 Q120 138 112 140 Q108 141 106 139"
          stroke="#8B6840"
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
        />
        <path
          d="M120 130 Q120 138 128 140 Q132 141 134 139"
          stroke="#8B6840"
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
        />

        {/* Tongue — cute, slightly out */}
        <path
          d="M115 139 Q120 146 125 139 Q124 144 120 145 Q116 144 115 139 Z"
          fill="#F472B6"
          opacity="0.8"
        />

        {/* Cheek blush */}
        <circle cx="78" cy="128" r="7" fill="#FB7185" opacity="0.2" />
        <circle cx="162" cy="128" r="7" fill="#FB7185" opacity="0.2" />

        {/* Magnifying glass — detective tool */}
        <g
          style={{ animation: 'toby-magnify 2s ease-in-out infinite' }}
          transform="rotate(-20 155 165)"
        >
          {/* Handle */}
          <rect x="172" y="150" width="28" height="6" rx="3" fill="#8B6840" stroke="#6B4E2E" strokeWidth="1.5" transform="rotate(35 186 153)" />
          {/* Glass ring */}
          <circle cx="155" cy="162" r="16" stroke="#10b981" strokeWidth="4" fill="none" />
          <circle cx="155" cy="162" r="13" fill="#34d399" opacity="0.15" />
          {/* Glass shine */}
          <path d="M148 156 Q145 158 146 164" stroke="white" strokeWidth="2" fill="none" strokeLinecap="round" opacity="0.6" />
        </g>

        {/* Scarf — emerald colored */}
        <path
          d="M88 162 Q120 172 152 162 L150 170 Q120 180 90 170 Z"
          fill="#10b981"
          opacity="0.85"
        />
        <path
          d="M148 166 Q156 172 153 182 Q150 186 146 184 L145 175 Z"
          fill="#10b981"
          opacity="0.85"
        />
        <path
          d="M92 168 Q88 175 90 183 Q93 186 96 184 L95 176 Z"
          fill="#10b981"
          opacity="0.7"
        />
      </g>
    </svg>
  );
}
