"use strict"

/**
 * 通用工具：MLCG 随机（seed 可复现，同 PUG/HRC）、洗牌、数组工具
 */

// MLCG：与 PUG modules/core/utils.js 相同算法
function random(game) {
	game.seed = (game.seed * 200105) % 34359738337
	return game.seed % 1000000 / 1000000
}

// 0..range-1 均匀整数
function randint(game, range) {
	return Math.floor(random(game) * range)
}

// 1..sides 骰子
function roll_die(game, sides) {
	return randint(game, sides) + 1
}

// Fisher-Yates 洗牌（用 game.seed）
function shuffle(game, arr) {
	const a = arr.slice()
	for (let i = a.length - 1; i > 0; i--) {
		const j = randint(game, i + 1)
		const t = a[i]
		a[i] = a[j]
		a[j] = t
	}
	return a
}

function removeItem(arr, item) {
	const i = arr.indexOf(item)
	if (i >= 0) arr.splice(i, 1)
}

function set_add(set, x) {
	if (!set.includes(x)) set.push(x)
}

function set_has(set, x) {
	return set.includes(x)
}

module.exports = { random, randint, roll_die, shuffle, removeItem, set_add, set_has }
