// 没用的小玩意：没什么用、但知道了会开心一下的小知识。
//
// 添加一条：复制一个对象，换一个没用过的 id，写上日期和两种语言的标题、正文。
// 页面按日期从新到旧排列；显示在左侧的编号是顺序号，不是 id，所以 id 不需要连续。
// 正文里的空行会分成段落。
//
// 下面三条是示例，可以直接改成你自己的收藏，或者删掉。

import { isCalendarDate } from '../lib/dates';

export type Curiosity = {
  id: number;
  date: string;
  zh: { topic: string; title: string; body: string };
  en: { topic: string; title: string; body: string };
};

export const curiosities: Curiosity[] = [
  {
    id: 3,
    date: '2026-12-09',
    zh: {
      topic: '海洋',
      title: '章鱼有三颗心脏',
      body: '两颗鳃心把血液送向鳃，一颗系统心把血液送往全身。章鱼游泳时，系统心会停止跳动，所以它更愿意贴着海底爬行。',
    },
    en: {
      topic: 'Ocean',
      title: 'An octopus has three hearts',
      body: 'Two branchial hearts push blood through the gills, and one systemic heart sends it around the body. The systemic heart stops beating while an octopus swims, which is one reason it prefers crawling along the seabed.',
    },
  },
  {
    id: 2,
    date: '2026-12-09',
    zh: {
      topic: '植物',
      title: '香蕉是浆果，草莓不是',
      body: '植物学上，浆果由单一子房发育而来，果皮肉质，种子包在果肉里。香蕉符合这个定义；草莓红色的部分其实是膨大的花托，表面那些小颗粒才是真正的果实。',
    },
    en: {
      topic: 'Botany',
      title: 'A banana is a berry; a strawberry is not',
      body: 'Botanically, a berry develops from a single ovary, with fleshy skin and seeds embedded in the flesh. A banana qualifies. The red part of a strawberry is actually a swollen receptacle, and the tiny “seeds” on its surface are the real fruits.',
    },
  },
  {
    id: 1,
    date: '2026-12-09',
    zh: {
      topic: '食物',
      title: '蜂蜜几乎不会变质',
      body: '蜂蜜含水量很低、酸性强，还含有能抑制微生物的过氧化氢，细菌和霉菌很难在其中繁殖。考古学家在埃及古墓里发现过三千多年前的蜂蜜，据说仍然可以食用。',
    },
    en: {
      topic: 'Food',
      title: 'Honey barely spoils',
      body: 'Honey is low in water, high in acidity and contains hydrogen peroxide, so microbes struggle to grow in it. Archaeologists have found honey in Egyptian tombs more than three thousand years old that was reportedly still edible.',
    },
  },
];

const badCuriosity = curiosities.find(entry => !isCalendarDate(entry.date));
if (badCuriosity) throw new Error(`Curiosity ${badCuriosity.id} needs a real YYYY-MM-DD date, got "${badCuriosity.date}".`);

export const orderedCuriosities = [...curiosities].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
