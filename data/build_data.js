"use strict"

/**
 * Wellington 数据构建管线
 * 输入：data/source/ 下 5 个 JSON（来自反混淆工程 analysis/，快照）
 * 输出：data.js（供服务端 rules.js 与前端 play.js 共用）
 * 用法：node data/build_data.js
 *
 * 结构约定（照 PUG 模式）：
 *   spaces    1-based 数组（index 0 占位 {}），每项含 connections 邻接表
 *   space_name  {英文名: id}
 *   space_zh    {英文名: 中文名}（显示层映射，业务键永远是英文名）
 *   cards     1-based 数组（number 即 index），flags 展开为布尔
 *   card_name  {英文名: number}
 *   card_zh    {英文名: 中文名}
 *   edges     128 条 {from, to, type}
 *   deployment 原样（两剧本 × 4 阵营）
 *   combat    战斗常量
 */

const fs = require("fs")
const path = require("path")

const SRC = path.join(__dirname, "source")
const OUT = path.join(__dirname, "..", "data.js")

function load(name) {
	return JSON.parse(fs.readFileSync(path.join(SRC, name), "utf8"))
}

const mapData = load("map-data.json")
const cardsData = load("cards.json")
const cardEvents = load("card-events.json")
const deployment = load("deployment.json")
const combat = load("combat-rules.json")

// ---------- 地点 ----------
const spaces = [{}]
const space_name = {}
mapData.formations.forEach((f) => {
	const s = {
		id: f.id,
		name: f.name,
		nation: f.nation,
		buildNation: f.buildNation,
		control: f.control, // 初始控制阵营 BR/FN/FS/SP
		economy: f.economy,
		isKey: !!f.isKey,
		fortress: f.fortress,
		x: f.x,
		y: f.y,
	}
	spaces[s.id] = s
	space_name[s.name] = s.id
})

// 邻接表
mapData.connections.forEach((e) => {
	const a = space_name[e.from]
	const b = space_name[e.to]
	if (!a || !b) throw new Error("未知地点: " + e.from + "/" + e.to)
	if (!spaces[a].connections) spaces[a].connections = []
	if (!spaces[b].connections) spaces[b].connections = []
	spaces[a].connections.push({ to: b, type: e.type })
	spaces[b].connections.push({ to: a, type: e.type })
})

// ---------- 卡牌 ----------
const cards = [{}]
const card_name = {}
const numbered = cardsData.cards.filter((c) => c.number !== null)
numbered.sort((a, b) => a.number - b.number)
numbered.forEach((c) => {
	const flags = {}
	for (const f of c.flags) flags[f] = true
	const card = {
		number: c.number,
		name: c.name,
		ops: c.ops,
		parent: c.parent,
		flags, // f=响应 l=事件 g=战斗 j=+卡 h=移除 m=事件后洗牌 s=轰炸 n=战斗轮 i t
	}
	// qRef：97 = 'a' 同盟有利、102 = 'f' 法军有利
	if (c.qRef === 97) card.q = "a"
	else if (c.qRef === 102) card.q = "f"
	cards[card.number] = card
	card_name[card.name] = card.number
})

// ---------- 事件文本（英文碎片，备用/对照） ----------
const card_events = {}
cardEvents.events.forEach((e) => {
	card_events[e.number] = { name: e.name, eventStrings: e.eventStrings || [] }
})

// ---------- 中文映射（初稿译名，用户审校后在此表修订） ----------
const space_zh = {
	"Albacete": "阿尔瓦塞特", "Alicante": "阿利坎特", "Almaraz": "阿尔马拉斯", "Almeida": "阿尔梅达",
	"Almería": "阿尔梅里亚", "Aranjuez": "阿兰胡埃斯", "Astorga": "阿斯托加", "Avila": "阿维拉",
	"Badajoz": "巴达霍斯", "Barcelona": "巴塞罗那", "Barrosa": "巴罗萨", "Bayonne": "巴约讷",
	"Bilbao": "毕尔巴鄂", "Bordeaux": "波尔多", "Braga": "布拉加", "Buçaco": "布萨科",
	"Burgos": "布尔戈斯", "Caceres": "卡塞雷斯", "Cádiz": "加的斯", "Cartagena": "卡塔赫纳",
	"Castellón": "卡斯特利翁", "Castuera": "卡斯特拉", "Ciudad Real": "雷阿尔城", "Ciudad Rodrigo": "罗德里戈城",
	"Córdoba": "科尔多瓦", "Cuenca": "昆卡", "Don Benito": "本尼托镇", "Elvas": "埃尔瓦斯",
	"Escorial": "埃斯科里亚尔", "Fuentes de Oñoro": "奥尼奥罗泉", "Gerona": "赫罗纳", "Gérgal": "赫加尔",
	"Gibraltar": "直布罗陀", "Granada": "格拉纳达", "Guadalajara": "瓜达拉哈拉", "Guadarrama": "瓜达拉马",
	"Huesca": "韦斯卡", "Jaén": "哈恩", "La Coruña": "拉科鲁尼亚", "León": "莱昂",
	"Lérida": "莱里达", "Lerma": "莱尔马", "Limoge": "利摩日", "Linares": "利纳雷斯",
	"Lisboa": "里斯本", "Lumbrales": "伦布拉莱斯", "Madrid": "马德里", "Málaga": "马拉加",
	"Mérida": "梅里达", "Mértola": "梅尔托拉", "Miranda": "米兰达", "Molina": "莫利纳",
	"Motril": "莫特里尔", "Murcia": "穆尔西亚", "Narbonne": "纳博讷", "Oviedo": "奥维耶多",
	"Palma": "帕尔马", "Pamplona": "潘普洛纳", "Pancorbo": "潘科尔沃", "Pau": "波城",
	"Perpignan": "佩皮尼昂", "Plasencia": "普拉森西亚", "Pontevedra": "蓬特韦德拉", "Porto": "波尔图",
	"Portsmouth": "朴茨茅斯", "Ronda": "龙达", "Salamanca": "萨拉曼卡", "Saldaña": "萨尔达尼亚",
	"San Sebastían": "圣塞巴斯蒂安", "Santander": "桑坦德", "Santiago de Compostela": "圣地亚哥-德孔波斯特拉",
	"Setúbal": "塞图巴尔", "Sevilla": "塞维利亚", "Soustans": "苏斯唐", "Talavera de la Reina": "塔拉韦拉-德拉雷纳",
	"Tarragona": "塔拉戈纳", "Teruel": "特鲁埃尔", "Toledo": "托莱多", "Tortosa": "托尔托萨",
	"Toulouse": "图卢兹", "Trujillo": "特鲁希略", "Utiel": "乌蒂尔", "Valencia": "巴伦西亚",
	"Valladolid": "巴利亚多利德", "Vigo": "维哥", "Villafranca": "比利亚弗兰卡", "Vitoria": "维多利亚",
	"Vivero": "维韦罗", "Yecla": "耶克拉", "Zamora": "萨莫拉", "Zaragoza": "萨拉戈萨",
}

const card_zh = {
	"Form Square": "方阵",
	"The Cavalry Brigade": "骑兵旅",
	"Mud, Mud & More Mud": "泥泞，泥泞，还是泥泞",
	"Russian Front": "俄国前线",
	"Disaster on the Rhine": "莱茵河上的灾难",
	"Viceroys Overthrown": "总督被推翻",
	"Loot & Pillage": "掠夺与洗劫",
	"Bombardment": "炮击",
	"Passes Blocked": "山口被封锁",
	"Bridges Washed Away": "桥梁被冲毁",
	"Another Day of Battle": "再战一日",
	"Riding to the Rescue": "驰援",
	"Atrocity": "暴行",
	"With Cold Iron": "以冷铁相向",
	"The Forlorn Hope": "敢死队",
	"La Sortie/Siege Relief": "突围出击/解围",
	"Portuguese Unrest": "葡萄牙动乱",
	"Royal Intervention": "王室干预",
	"Los Bandidos de Sierra": "山地的强盗",
	"La Patrie En Danger": "祖国在危难中",
	"Really Big Guns": "真正的重炮",
	"Ally Insulted": "盟友受辱",
	"Humbugged": "被愚弄",
	"The Hand of God": "上帝之手",
	"The General Staff": "总参谋部",
	"Italian Adventure": "意大利冒险",
	"Heavy Guns Stuck": "重炮陷入泥泞",
	"Artillery Duel": "炮战",
	"Skirmishers Front!": "散兵上前！",
	"Fortified Village": "设防村庄",
	"Sauve qui peut!": "各自逃命！",
	"Before I was a Marshal I was a Grenadier": "当元帅之前我是掷弹兵",
	"Leader Disgraced": "指挥官蒙羞",
	"Sieze the Initiative": "夺取先机",
	"Juramentados": "宣誓者",
	"The Scovell Ciphers": "斯科维尔密码",
	"Hasty Fortress": "仓促堡垒",
	"The Emperor Beckons": "皇帝的召唤",
	"Royalist Dissent": "保王党的不满",
	"Call for Reinforcements": "请求增援",
	"Stragglers": "掉队者",
	"Fog of War: Confusion Reigns at Headquarters": "战争迷雾：混乱笼罩司令部",
	"Dysentery": "痢疾",
	"Turning Movement": "迂回机动",
	"Column Harassed": "纵队受扰",
	"Corruption & Sabotage": "腐败与破坏",
	"Call up the Next Class": "征召下一批兵员",
	"Rally!": "重整！",
	"Rear Guard": "后卫",
	"Extended Campaign": "战局延长",
	"To the Death": "战至最后一刻",
	"Leader Wounded": "指挥官负伤",
	"Concentration of Forces": "兵力集中",
	"Panic": "恐慌",
	"Outflanked!": "被包抄！",
	"Cavalry Raids": "骑兵突袭",
	"House of Rothschild": "罗斯柴尔德家族",
	"Sieze the High Ground": "抢占高地",
	"Bravest of the Brave": "勇者中的勇者",
	"Turncoats": "变节者",
	"Lancers": "枪骑兵",
	"Nationalist Uprising": "民族主义起义",
	"British Soldiers": "英军士兵",
	"Canada Invaded": "加拿大被入侵",
	"Palace Intrigue": "宫廷阴谋",
	"Commander's Health": "指挥官的健康",
	"Conflicting Orders": "相互冲突的命令",
	"Train des Equipages": "辎重队",
	"Descent from the Sea": "海上登陆",
	"Massed Grenadiers": "成群的掷弹兵",
	"Sappers & Pioneers": "工兵与先锋",
	"The Other Wellesley": "另一位韦尔斯利",
	"Conscripts": "新兵",
	"Field Fortifications": "野战工事",
	"Baggage Train Taken": "辎重队被截获",
	"Exploring Officers/Spies": "侦察军官/间谍",
	"War Without End": "无休止的战争",
	"Reversal of Fortune": "时来运转",
	"Dilatory": "拖延",
	"Inefficient Intendant": "无能的军需官",
	"Thunder & Lightning": "雷霆与闪电",
	"Scum of the Earth": "人渣",
	"A Change of Plans": "计划变更",
	"Beaten and Dispersed": "被打散",
	"All the Emperor's Horses": "皇帝的所有马匹",
	"The Eagles Come South": "鹰旗南来",
	"Militia": "民兵",
	"Partisans": "游击队",
	"The Church": "教会",
	"The Spanish Mob": "西班牙暴民",
	"The Wild Geese": "野鹅",
	"Guerillas Strike": "游击队员出击",
	"Admirality/Hearts of Oak": "海军部/橡木之心",
	"Cavalry of St. George": "圣乔治骑兵",
	"The Rifle Brigade": "来复枪旅",
	"Bloody Bagpipes": "血腥风笛",
	"Damn Good Ground": "绝佳地形",
	"The Light Division": "轻装师",
	"Young Guard": "青年近卫军",
	"Pontoon Trains": "浮桥队",
	"German Conscripts": "德国新兵",
	"Chasseurs & Hussars": "猎骑兵与骠骑兵",
	"Naval Support": "海军支援",
	"Imperial Favor": "皇帝的恩宠",
	"Afrancesados": "亲法派",
	"Dragoons": "龙骑兵",
	"Cuirassiers Charge": "胸甲骑兵冲锋",
	"March to the Guns": "奔向炮声",
	"'Duke of Damnation'": "“诅咒公爵”",
	"Twelve-Pounders": "十二磅炮",
}

// ---------- 将军（评级取自 analysis/04-地图与数据.md 04:269-276） ----------
const generals = [
	{ name: "Wellington", faction: "BR", combat: 5, command: 9 },
	{ name: "Beresford", faction: "BR", combat: 2, command: 6 },
	{ name: "Hill", faction: "BR", combat: 2, command: 4 },
	{ name: "Marmont", faction: "FN", combat: 2, command: 6 },
	{ name: "Clausel", faction: "FN", combat: 2, command: 4 },
	{ name: "Joseph", faction: "FN", combat: 1, command: 4 },
	{ name: "Soult", faction: "FS", combat: 4, command: 9 },
	{ name: "Suchet", faction: "FS", combat: 3, command: 6 },
	{ name: "Drouet", faction: "FS", combat: 2, command: 4 },
	{ name: "Blake", faction: "SP", combat: 2, command: 6 },
	{ name: "Castaños", faction: "SP", combat: 1, command: 6 },
	{ name: "De España", faction: "SP", combat: 1, command: 4 },
]

// ---------- 力池总量（Factions.java 构造，04 文档 04:269-276） ----------
// 部署 JSON 只含开局上版的单位；池中剩余 = 总量 - 部署量
const faction_pools = {
	BR: { 1: 14, 2: 6, 4: 3 },
	FN: { 1: 23, 2: 8, 4: 3 },
	FS: { 1: 23, 2: 8, 4: 3 },
	SP: { 1: 23, 2: 9, 4: 6 },
}

// ---------- 输出 ----------
const data = {
	meta: {
		game: "Wellington: The Peninsular War",
		version: "4.6 (Wargameroom Internet Wellington)",
		source: "E:\\wgr\\反混淆项目\\wellington-work\\analysis (deobfuscation project)",
		generated: new Date().toISOString(),
		map: { image: "wellmap.jpg", width: 3400, height: 2197, scale: 0.4 },
	},
	spaces,
	space_name,
	space_zh,
	edges: mapData.connections.map((e) => ({ from: e.from, to: e.to, type: e.type })),
	cards,
	card_name,
	card_zh,
	card_events,
	deployment,
	generals,
	faction_pools,
	combat,
}

let out = "// 由 data/build_data.js 生成，勿手改。\n"
out += "var data = " + JSON.stringify(data, null, 1) + ";\n"
out += "if (typeof module !== \"undefined\") module.exports = data;\n"
fs.writeFileSync(OUT, out)

console.log("data.js 生成完成:")
console.log("  spaces:", spaces.length - 1, "| edges:", mapData.connections.length)
console.log("  cards:", cards.length - 1, "| deployment:", Object.keys(deployment).join("/"))
console.log("  space_zh:", Object.keys(space_zh).length, "| card_zh:", Object.keys(card_zh).length)
