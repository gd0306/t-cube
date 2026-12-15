import { COLLECTIBLE_CATALOG, collectibleSpec } from '../../src/core/collectible-catalog';
import { COLLECTIBLE_AWAKENING_DURATION, COLLECTIBLE_MAX_ENVELOPE, CollectibleShell } from '../../src/renderer/collectible';

export { COLLECTIBLE_AWAKENING_DURATION, COLLECTIBLE_MAX_ENVELOPE, CollectibleShell, collectibleSpec };

const LAB_THEME_PALETTES = {
    quantumFrost: {
        accent: '#5be3ff',
        lightInk: '#0b6d9e',
        detail: '极光冰蓝菲涅尔晶壳 · 冷白棱边电路 · 冰蓝扫光觉醒',
    },
    fusionCore: {
        accent: '#ff8a38',
        lightInk: '#b23e00',
        detail: '暗曜黑晶外壳 · 内部悬浮炽橙聚变八面体核与内层热晕',
    },
    arcOverdrive: {
        accent: '#8f74ff',
        lightInk: '#5430c9',
        detail: '双环交叉高压电弧核 · 倾斜外溢电离光环 · 22 颗雷电微粒 · 悬停电弧趋近',
    },
    astralPrism: {
        accent: '#ffd978',
        lightInk: '#935800',
        detail: '全息色散晶壳 · 悬浮星芒棱晶核 · 双轴星轨光环 · 42 颗流光星屑',
    },
    eventHorizon: {
        accent: '#ffb64f',
        lightInk: '#642bc4',
        detail: '奇点黑洞球与倾斜吸积盘 · 双层星轨 · 4 枚浮游光翼 · 72 颗旋涡星尘 · 坍缩爆发觉醒',
    },
};

export const LAB_THEMES = COLLECTIBLE_CATALOG.map((spec, index) => ({
    ...spec,
    index,
    numberLabel: String(index + 1).padStart(2, '0'),
    accent: LAB_THEME_PALETTES[spec.id].accent,
    lightInk: LAB_THEME_PALETTES[spec.id].lightInk,
    detail: LAB_THEME_PALETTES[spec.id].detail,
}));
