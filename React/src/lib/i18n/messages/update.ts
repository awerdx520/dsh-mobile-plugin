// 2026-12-06 需求变更：更新功能整体撤掉，领域表只留版本号两条，其余文案随更新卡一起删除。
/**
 * 面板文案：版本号兜底（更新卡阶段留下的两条，连接状态卡仍在用）。
 */
import type { PanelMessages } from './shell.ts'

export const UPDATE: PanelMessages = {
  'zh-Hans': {
    'panel.update.unknownVersion': '未知版本',
    'panel.update.runningVersion': '运行中版本',
  },
  'zh-Hant': {
    'panel.update.unknownVersion': '未知版本',
    'panel.update.runningVersion': '執行中版本',
  },
  en: {
    'panel.update.unknownVersion': 'Unknown version',
    'panel.update.runningVersion': 'Running version',
  },
  ja: {
    'panel.update.unknownVersion': '不明なバージョン',
    'panel.update.runningVersion': '実行中のバージョン',
  },
  ko: {
    'panel.update.unknownVersion': '알 수 없는 버전',
    'panel.update.runningVersion': '실행 중 버전',
  },
  de: {
    'panel.update.unknownVersion': 'Unbekannte Version',
    'panel.update.runningVersion': 'Laufende Version',
  },
  es: {
    'panel.update.unknownVersion': 'Versión desconocida',
    'panel.update.runningVersion': 'Versión en ejecución',
  },
  fr: {
    'panel.update.unknownVersion': 'Version inconnue',
    'panel.update.runningVersion': 'Version en cours',
  },
  pt: {
    'panel.update.unknownVersion': 'Versão desconhecida',
    'panel.update.runningVersion': 'Versão em execução',
  },
  ru: {
    'panel.update.unknownVersion': 'Неизвестная версия',
    'panel.update.runningVersion': 'Работающая версия',
  },
  tr: {
    'panel.update.unknownVersion': 'Bilinmeyen sürüm',
    'panel.update.runningVersion': 'Çalışan sürüm',
  },
}
