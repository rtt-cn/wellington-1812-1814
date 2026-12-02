"use strict"

/**
 * Wellington 常量
 * 2 人局：房间角色 = French / Allied（RTT 房间仅 2 人）
 * 数据层保留 4 阵营码：FN 北法 / FS 南法 / BR 英国 / SP 西班牙
 */

const S = {
	// 房间角色（玩家）
	FRENCH: "French",
	ALLIED: "Allied",

	// 数据层阵营码（4 个）
	FN: "FN",
	FS: "FS",
	BR: "BR",
	SP: "SP",

	// Java 阵营字符：'a' = 同盟(英/西/葡)、'f' = 法(北/南)
	SIDE_FR: "f",
	SIDE_AL: "a",

	// 剧本
	SCENARIO_1812: "1812 Start",
	SCENARIO_1813: "1813 Start",
	SCENARIO_RANDOM: "Random Scenario",

	// 地点类型/边类型
	EDGE_CROSSING: "c", // 渡口
	EDGE_RIVER: "r",    // 河流
	EDGE_ROUGH: "z",    // 崎岖
	EDGE_PASS: "p",     // 山口

	// 兵种类型码（= SP 面值）
	UNIT_INFANTRY: 1,
	UNIT_CAVALRY: 2,
	UNIT_ARTILLERY: 4,

	// 手牌/资源
	HAND_SIZE: 8,
	RESOURCE_MAX: 5,

	// 洗牌时从堆顶可再抽的哨兵（Java 99 = "掷骰补强"）
	REINFORCE_SENTINEL: 99,
}

// 阵营码 → 阵营字符
S.side_of = (nation_code) => (nation_code === "FN" || nation_code === "FS" ? "f" : "a")

// 房间角色 → 数据层阵营码列表
S.factions_of_role = (role) => (role === S.FRENCH ? [S.FN, S.FS] : [S.BR, S.SP])

module.exports = S
