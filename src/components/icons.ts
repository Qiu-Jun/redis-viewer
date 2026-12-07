import { h } from 'vue'
import type { VNode } from 'vue'
import type { RedisKeyType } from '../../shared/ipc-types'

export type IconComponent = () => VNode

/** Feather 风格线性图标（stroke 继承 currentColor，无第三方图标依赖） */
function svgIcon(paths: string[]): IconComponent {
  return () =>
    h(
      'svg',
      {
        xmlns: 'http://www.w3.org/2000/svg',
        viewBox: '0 0 24 24',
        width: '1em',
        height: '1em',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round'
      },
      paths.map((d) => h('path', { d }))
    )
}

export const IconDatabase = svgIcon([
  'M21 5c0 1.66-4 3-9 3S3 6.66 3 5s4-3 9-3 9 1.34 9 3z',
  'M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5',
  'M3 12c0 1.66 4 3 9 3s9-1.34 9-3'
])
export const IconFolder = svgIcon(['M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z'])
export const IconString = svgIcon([
  'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
  'M14 2v6h6',
  'M16 13H8',
  'M16 17H8',
  'M10 9H8'
])
export const IconHash = svgIcon(['M4 9h16', 'M4 15h16', 'M10 3 8 21', 'M16 3l-2 18'])
export const IconList = svgIcon([
  'M8 6h13',
  'M8 12h13',
  'M8 18h13',
  'M3 6h.01',
  'M3 12h.01',
  'M3 18h.01'
])
export const IconSet = svgIcon(['M12 2 2 7l10 5 10-5-10-5z', 'M2 17l10 5 10-5', 'M2 12l10 5 10-5'])
export const IconZset = svgIcon(['M18 20V10', 'M12 20V4', 'M6 20v-6'])
export const IconStream = svgIcon(['M22 12h-4l-3 9L9 3l-3 9H2'])
export const IconSearch = svgIcon(['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M21 21l-4.35-4.35'])
export const IconRefresh = svgIcon([
  'M23 4v6h-6',
  'M1 20v-6h6',
  'M3.51 9a9 9 0 0 1 14.85-3.36L23 10',
  'M1 14l4.64 4.36A9 9 0 0 0 20.49 15'
])
export const IconPlus = svgIcon(['M12 5v14', 'M5 12h14'])
export const IconTrash = svgIcon([
  'M3 6h18',
  'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6',
  'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
  'M10 11v6',
  'M14 11v6'
])
export const IconEdit = svgIcon([
  'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7',
  'M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z'
])
export const IconCopy = svgIcon([
  'M9 9h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2z',
  'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'
])
export const IconTerminal = svgIcon(['M4 17l6-6-6-6', 'M12 19h8'])
export const IconSun = svgIcon([
  'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  'M12 1v2',
  'M12 21v2',
  'M4.22 4.22l1.42 1.42',
  'M18.36 18.36l1.42 1.42',
  'M1 12h2',
  'M21 12h2',
  'M4.22 19.78l1.42-1.42',
  'M18.36 5.64l1.42-1.42'
])
export const IconMoon = svgIcon(['M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'])
export const IconClock = svgIcon(['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'])
export const IconZap = svgIcon(['M13 2 3 14h9l-1 8 10-12h-9l1-8z'])
export const IconPower = svgIcon(['M18.36 6.64a9 9 0 1 1-12.73 0', 'M12 2v10'])
export const IconSave = svgIcon([
  'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z',
  'M17 21v-8H7v8',
  'M7 3v5h8'
])
export const IconClose = svgIcon(['M18 6 6 18', 'M6 6l12 12'])
export const IconMinus = svgIcon(['M5 12h14'])
export const IconSquare = svgIcon(['M4 4h16v16H4z'])
export const IconRestore = svgIcon(['M16 4H4v12', 'M8 8h12v12H8z'])
export const IconMore = svgIcon([
  'M4 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
  'M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
  'M18 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0'
])
export const IconSettings = svgIcon([
  'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z'
])
export const IconDownload = svgIcon(['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'])
export const IconUpload = svgIcon(['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M17 8l-5-5-5 5', 'M12 3v12'])
export const IconRadio = svgIcon([
  'M4.9 19.1C1 15.2 1 8.8 4.9 4.9',
  'M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5',
  'M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5',
  'M19.1 4.9C23 8.8 23 15.1 19.1 19',
  'M10 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0'
])
export const IconActivity = svgIcon(['M22 12h-4l-3 9L9 3l-3 9H2'])
export const IconCheckSquare = svgIcon(['M9 11l3 3L22 4', 'M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'])
export const IconPause = svgIcon(['M6 4h4v16H6z', 'M14 4h4v16h-4z'])
export const IconPlay = svgIcon(['M5 3l14 9-14 9V3z'])
export const IconSend = svgIcon(['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'])
export const IconServer = svgIcon(['M2 2h20v8H2z', 'M2 14h20v8H2z', 'M6 6h.01', 'M6 18h.01'])
export const IconAlert = svgIcon([
  'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z',
  'M12 9v4',
  'M12 17h.01'
])
export const IconKeyboard = svgIcon([
  'M2 6h20v12H2z',
  'M6 10h.01',
  'M10 10h.01',
  'M14 10h.01',
  'M18 10h.01',
  'M6 14h.01',
  'M18 14h.01',
  'M9 14h6'
])
export const IconFolderOpen = svgIcon([
  'M2 10h6l2-3h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10z',
  'M2 10V5a2 2 0 0 1 2-2h5l2 3'
])

/** 按 Redis Key 类型取图标 */
export function typeIcon(type: RedisKeyType): IconComponent {
  switch (type) {
    case 'string':
      return IconString
    case 'hash':
      return IconHash
    case 'list':
      return IconList
    case 'set':
      return IconSet
    case 'zset':
      return IconZset
    case 'stream':
      return IconStream
    default:
      return IconDatabase
  }
}
