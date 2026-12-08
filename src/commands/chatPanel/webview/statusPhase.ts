
/**
 * Maps a running-process status string to a visual phase with its own color
 * and an animated SVG icon. Kept framework-free so it works in the webview.
 */
export type StatusPhase = 'coding' | 'scouting' | 'executing' | 'thinking' | 'explaining' | 'other';

export interface StatusPhaseInfo {
    phase: StatusPhase;
    color: string;
    svg: string;
}

const COLORS: Record<StatusPhase, string> = {
    coding: '#4ea1ff',
    scouting: '#2ecc71',
    executing: '#e5a000',
    thinking: '#b57bff',
    explaining: '#00c2c7',
    other: '#e59100',
};

function classifyStatus(text: string): StatusPhase {
    const t = (text || '').toLowerCase();
    if (t.includes('preparing code execution') || t.includes('executing') || t.includes('running code') || t.includes('run the code')) {
        return 'executing';
    }
    if (t.includes('scouting') || t.includes('research') || t.includes('grep') || t.includes('scan') || t.includes('librarian') || t.includes('searching')) {
        return 'scouting';
    }
    if (t.includes('coding') || t.includes('applying') || t.includes('writing file') || t.includes('editing')) {
        return 'coding';
    }
    if (t.includes('thinking') || t.includes('reasoning') || t.includes('evaluating') || t.includes('analyz')) {
        return 'thinking';
    }
    if (t.includes('explaining') || t.includes('writing response') || t.includes('drafting')) {
        return 'explaining';
    }
    return 'other';
}

function rotatingArc(color: string): string {
    return `<circle cx="12" cy="12" r="9" fill="none" stroke="${color}" stroke-width="2.5"
        stroke-linecap="round" stroke-dasharray="16 40">
        <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12"
            dur="1s" repeatCount="indefinite"/>
    </circle>`;
}

function svgForPhase(phase: StatusPhase, color: string): string {
    const open = `<svg class="status-phase-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" xmlns="http://www.w3.org/2000/svg">`;
    switch (phase) {
        case 'coding': {
            // Rotating arc + two code brackets that gently pulse.
            return `${open}
                ${rotatingArc(color)}
                <path d="M9.2 9.2 L7.4 12 L9.2 14.8" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <animate attributeName="opacity" values="0.4;1;0.4" dur="1.6s" repeatCount="indefinite"/>
                </path>
                <path d="M14.8 9.2 L16.6 12 L14.8 14.8" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <animate attributeName="opacity" values="0.4;1;0.4" dur="1.6s" repeatCount="indefinite"/>
                </path>
            </svg>`;
        }
        case 'scouting': {
            // Radar sweep: pulsing concentric rings + rotating beam.
            return `${open}
                <circle cx="12" cy="12" r="3" fill="${color}" opacity="0.9">
                    <animate attributeName="r" values="2;3.2;2" dur="1.4s" repeatCount="indefinite"/>
                </circle>
                <circle cx="12" cy="12" r="6" stroke="${color}" stroke-width="1.4" opacity="0.7">
                    <animate attributeName="r" values="5;8.5;5" dur="1.8s" repeatCount="indefinite"/>
                    <animate attributeName="opacity" values="0.7;0.05;0.7" dur="1.8s" repeatCount="indefinite"/>
                </circle>
                <line x1="12" y1="12" x2="12" y2="4.5" stroke="${color}" stroke-width="1.6" stroke-linecap="round">
                    <animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="2s" repeatCount="indefinite"/>
                </line>
            </svg>`;
        }
        case 'executing': {
            // Terminal window with blinking cursor.
            return `${open}
                <rect x="3" y="5" width="18" height="14" rx="2.5" stroke="${color}" stroke-width="1.6"/>
                <path d="M6 9 L8.5 11.2 L6 13.4" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                <line x1="10.5" y1="13.4" x2="14" y2="13.4" stroke="${color}" stroke-width="1.6" stroke-linecap="round">
                    <animate attributeName="opacity" values="1;0;1" dur="1s" repeatCount="indefinite"/>
                </line>
            </svg>`;
        }
        case 'thinking': {
            // Three pulsing dots.
            return `${open}
                <circle cx="6" cy="12" r="2" fill="${color}">
                    <animate attributeName="opacity" values="0.3;1;0.3" dur="1.2s" begin="0s" repeatCount="indefinite"/>
                </circle>
                <circle cx="12" cy="12" r="2" fill="${color}">
                    <animate attributeName="opacity" values="0.3;1;0.3" dur="1.2s" begin="0.2s" repeatCount="indefinite"/>
                </circle>
                <circle cx="18" cy="12" r="2" fill="${color}">
                    <animate attributeName="opacity" values="0.3;1;0.3" dur="1.2s" begin="0.4s" repeatCount="indefinite"/>
                </circle>
            </svg>`;
        }
        case 'explaining': {
            // Speech bubble with rising dots.
            return `${open}
                <path d="M4 6.5 a2 2 0 0 1 2 -2 h12 a2 2 0 0 1 2 2 v7 a2 2 0 0 1 -2 2 h-7 l-4 3 v-3 h-1 a2 2 0 0 1 -2 -2 z"
                    stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/>
                <circle cx="9" cy="10" r="1.1" fill="${color}">
                    <animate attributeName="opacity" values="0.4;1;0.4" dur="1.2s" repeatCount="indefinite"/>
                </circle>
                <circle cx="12.5" cy="10" r="1.1" fill="${color}">
                    <animate attributeName="opacity" values="0.4;1;0.4" dur="1.2s" begin="0.2s" repeatCount="indefinite"/>
                </circle>
                <circle cx="16" cy="10" r="1.1" fill="${color}">
                    <animate attributeName="opacity" values="0.4;1;0.4" dur="1.2s" begin="0.4s" repeatCount="indefinite"/>
                </circle>
            </svg>`;
        }
        default: {
            return `${open}${rotatingArc(color)}</svg>`;
        }
    }
}

export function resolveStatusPhase(statusText?: string): StatusPhaseInfo {
    const phase = classifyStatus(statusText || '');
    return { phase, color: COLORS[phase], svg: svgForPhase(phase, COLORS[phase]) };
}
