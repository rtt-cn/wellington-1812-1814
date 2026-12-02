"use strict"

/**
 * 生成 docs/ 翻译对照表（供用户审校中文译名）
 * 输出：卡牌对照表.csv / 地点对照表.csv / 将军对照表.csv（UTF-8 BOM）
 * 用法：node docs/gen_tables.js
 */

const fs = require("fs")
const path = require("path")
const data = require("../data.js")

const OUT = __dirname
const BOM = "\uFEFF"

const general_zh = {
	"Wellington": "威灵顿", "Beresford": "贝雷斯福德", "Hill": "希尔",
	"Marmont": "马尔蒙", "Clausel": "克洛泽尔", "Joseph": "约瑟夫",
	"Soult": "苏尔特", "Suchet": "絮歇", "Drouet": "德鲁埃",
	"Blake": "布莱克", "Castaños": "卡斯塔尼奥斯", "De España": "德·埃斯帕尼亚",
}

const faction_zh = { FN: "北法", FS: "南法", BR: "英国", SP: "西班牙" }

function w(file, rows) {
	let out = rows.map((r) => r.map((c) => (c === null || c === undefined ? "" : String(c))).join(",")).join("\n")
	fs.writeFileSync(path.join(OUT, file), BOM + out)
	console.log("写出", file, "（" + rows.length + " 行）")
}

// ---------- 卡牌对照表 ----------
{
	const rows = [["编号", "英文名", "中文名", "Ops", "标志", "归属堆"]]
	const parent_zh = { CardDeck: "主牌堆", CardHomeCard: "家卡", ServerSelect: "主牌堆(强打)" }
	for (const c of data.cards) {
		if (!c || !c.name) continue
		const flags = []
		if (c.flags.j) flags.push("+")
		if (c.flags.f) flags.push("响应")
		if (c.flags.g) flags.push("战斗")
		if (c.flags.l) flags.push("事件")
		if (c.flags.h) flags.push("移除")
		if (c.flags.m) flags.push("洗牌")
		rows.push([c.number, c.name, data.card_zh[c.name] || "", c.ops, flags.join(" "), parent_zh[c.parent] || c.parent])
	}
	w("卡牌对照表.csv", rows)
}

// ---------- 地点对照表 ----------
{
	const rows = [["编号", "英文名", "中文名", "国家", "KEY", "要塞", "经济", "X", "Y"]]
	for (const s of data.spaces) {
		if (!s || !s.name) continue
		rows.push([s.id, s.name, data.space_zh[s.name] || "", s.nation, s.isKey ? "是" : "", s.fortress, s.economy, s.x, s.y])
	}
	w("地点对照表.csv", rows)
}

// ---------- 将军对照表 ----------
{
	const rows = [["英文名", "中文名", "阵营", "战斗评级", "指挥评级"]]
	for (const g of data.generals) {
		rows.push([g.name, general_zh[g.name] || "", faction_zh[g.faction] || g.faction, g.combat, g.command])
	}
	w("将军对照表.csv", rows)
}
