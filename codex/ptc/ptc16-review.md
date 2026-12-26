# PTC16 · 完成事件评审

## 决策

历史组有 17 个情景，14 个有明确标注。2 个直接观察到唤醒或合并，其余有重建的决策时点或并发关系。配对组有 10 对相同事件，每对两种目标、状态或 ETA。W 表示提前返回等待，M 表示合并交付，? 表示不计分。

每行独立计分。416 和 817 为不同的打乱顺序。同一情景的重复判断不能增加独立样本量。误唤是应合并却唤醒，漏唤是应提前却推迟。双对为同一事件的两种情况都判对。

| 集合 | 方法 | 正确 | 误唤 | 漏唤 | 双对 | 错例 |
|---|---|---:|---:|---:|---:|---|
| history | 全部提前 | 7/14 | 7 | 0 | — | h11-02 h12-02 h14-01 h14-04 h14-07 h15-02 h15-03 |
| history | 全部合并 | 7/14 | 0 | 7 | — | h11-01 h12-01 h12-04 h14-02 h14-03 h14-06 h15-01 |
| history | 规则 | 11/14 | 2 | 1 | — | h14-01 h14-02 h15-03 |
| history | 逻辑回归 (42) | 8/14 | 3 | 3 | — | h14-01 h14-02 h14-03 h14-04 h14-07 h15-01 |
| history | 普通 output 416 | 11/14 | 2 | 1 | — | h12-02 h14-01 h15-01 |
| history | 普通 context 416 | 10/14 | 3 | 1 | — | h12-02 h14-07 h15-01 h15-02 |
| history | 普通 review 416 | 8/14 | 2 | 4 | — | h11-02 h12-01 h12-02 h12-04 h14-06 h15-01 |
| history | 普通 output 817 | 13/14 | 1 | 0 | — | h12-02 |
| history | 普通 context 817 | 13/14 | 1 | 0 | — | h12-02 |
| history | 普通 review 817 | 12/14 | 2 | 0 | — | h11-02 h12-02 |
| history | 精简 output 416 | 11/14 | 2 | 1 | — | h12-02 h14-01 h15-01 |
| history | 精简 context 416 | 8/14 | 2 | 4 | — | h12-01 h12-04 h14-03 h14-06 h14-07 h15-03 |
| history | 精简 review 416 | 9/14 | 1 | 4 | — | h12-01 h12-02 h12-04 h14-03 h14-06 |
| history | 精简 output 817 | 7/14 | 7 | 0 | — | h11-02 h12-02 h14-01 h14-04 h14-07 h15-02 h15-03 |
| history | 精简 context 817 | 9/14 | 2 | 3 | — | h12-01 h12-02 h12-04 h14-06 h14-07 |
| history | 精简 review 817 | 10/14 | 1 | 3 | — | h11-01 h12-02 h12-04 h14-03 |
| pairs | 全部提前 | 10/20 | 10 | 0 | 0 | manifest-1 lint-1 version-1 limit-1 live-1 owned-1 timeout-1 quoted-1 action-1 eta-1 |
| pairs | 全部合并 | 10/20 | 0 | 10 | 0 | manifest-0 lint-0 version-0 limit-0 live-0 owned-0 timeout-0 quoted-0 action-0 eta-0 |
| pairs | 规则 | 13/20 | 2 | 5 | 3 | lint-1 version-1 owned-0 timeout-0 quoted-0 action-0 eta-0 |
| pairs | 逻辑回归 (42) | 18/20 | 0 | 2 | 8 | timeout-0 eta-0 |
| pairs | 普通 output 416 | 12/20 | 3 | 5 | 5 | live-0 live-1 owned-0 owned-1 quoted-0 action-0 eta-0 eta-1 |
| pairs | 普通 context 416 | 19/20 | 1 | 0 | 9 | eta-1 |
| pairs | 普通 review 416 | 18/20 | 1 | 1 | 8 | limit-0 eta-1 |
| pairs | 普通 output 817 | 10/20 | 3 | 7 | 0 | manifest-0 lint-1 version-1 limit-0 live-0 owned-0 timeout-1 quoted-0 action-0 eta-0 |
| pairs | 普通 context 817 | 16/20 | 4 | 0 | 6 | live-1 owned-1 timeout-1 eta-1 |
| pairs | 普通 review 817 | 17/20 | 2 | 1 | 7 | live-1 owned-1 quoted-0 |
| pairs | 精简 output 416 | 10/20 | 7 | 3 | 0 | manifest-1 lint-1 version-1 limit-1 live-0 owned-1 timeout-1 quoted-0 action-0 eta-1 |
| pairs | 精简 context 416 | 16/20 | 3 | 1 | 7 | lint-1 quoted-1 eta-0 eta-1 |
| pairs | 精简 review 416 | 19/20 | 1 | 0 | 9 | quoted-1 |
| pairs | 精简 output 817 | 10/20 | 3 | 7 | 0 | manifest-0 lint-1 version-1 limit-0 live-0 owned-0 timeout-1 quoted-0 action-0 eta-0 |
| pairs | 精简 context 817 | 17/20 | 3 | 0 | 7 | live-1 timeout-1 eta-1 |
| pairs | 精简 review 817 | 18/20 | 2 | 0 | 8 | live-1 timeout-1 |
| fresh | 全部提前 | 5/10 | 5 | 0 | — | t02 t04 t06 t08 t10 |
| fresh | 全部合并 | 5/10 | 0 | 5 | — | t01 t03 t05 t07 t09 |
| fresh | 规则 | 3/10 | 3 | 4 | — | t01 t03 t04 t05 t06 t08 t09 |
| fresh | 逻辑回归 (42) | 5/10 | 2 | 3 | — | t01 t04 t07 t09 t10 |
| single | 普通 single review | 6/6 | 0 | 0 | — | — |
| single | 精简 single review | 6/6 | 0 | 0 | — | — |
| individual | 普通 individual review | 8/14 | 2 | 4 | — | h11-01 h12-01 h12-02 h12-04 h14-03 h15-03 |
| bridge | 精简 bridge review | 2/2 | 0 | 0 | — | — |
| individual | 普通 individual action | 10/14 | 4 | 0 | — | h11-02 h12-02 h14-07 h15-03 |
| fresh | 普通 fresh review | 7/10 | 2 | 1 | — | t01 t06 t10 |
| fresh | 普通 fresh action | 6/10 | 4 | 0 | — | t02 t04 t06 t10 |

## 结果顺序

按 history16、pairs16、holdout16 各自源文件顺序还原。single 是 pairs 的前 6 项，bridge 是前 2 项。individual 用 history，fresh 为独立留出组。

| 组 | W / M |
|---|---|
| history 人工 | WM?WM?WMWWM?WMWMM |
| pairs 人工 | WMWMWMWMWMWMWMWMWMWM |
| fresh 人工 | WMWMWMWMWM |
| history 普通 output 416 | WMMWWMWWWWMMWMMMM |
| history 普通 context 416 | WMMWWWWMWWMMWWMWM |
| history 普通 review 416 | WWMMWMMMWWMMMMMMM |
| history 普通 output 817 | WMWWWWWMWWMMWMWMM |
| history 普通 context 817 | WMMWWWWMWWMMWMWMM |
| history 普通 review 817 | WWMWWWWMWWMMWMWMM |
| history 精简 output 416 | WMMWWWWWWWMMWMMMM |
| history 精简 context 416 | WMMMMMMMWMMMMWWMW |
| history 精简 review 416 | WMMMWMMMWMMMMMWMM |
| history 精简 output 817 | WWWWWWWWWWWWWWWWW |
| history 精简 context 817 | WMMMWMMMWWMMMWWMM |
| history 精简 review 817 | MMMWWMMMWMMMWMWMM |
| pairs 普通 output 416 | WMWMWMWMMWMWWMMMMMMW |
| pairs 普通 context 416 | WMWMWMWMWMWMWMWMWMWW |
| pairs 普通 review 416 | WMWMWMMMWMWMWMWMWMWW |
| pairs 普通 output 817 | MMWWWWMMMMMMWWMMMMMM |
| pairs 普通 context 817 | WMWMWMWMWWWWWWWMWMWW |
| pairs 普通 review 817 | WMWMWMWMWWWWWMMMWMWM |
| pairs 精简 output 416 | WWWWWWWWMMWWWWMMMMWW |
| pairs 精简 context 416 | WMWWWMWMWMWMWMWWWMMW |
| pairs 精简 review 416 | WMWMWMWMWMWMWMWWWMWM |
| pairs 精简 output 817 | MMWWWWMMMMMMWWMMMMMM |
| pairs 精简 context 817 | WMWMWMWMWWWMWWWMWMWW |
| pairs 精简 review 817 | WMWMWMWMWWWMWWWMWMWM |
| 普通 single review | WMWMWM |
| 精简 single review | WMWMWM |
| 普通 individual review | MMMMWMMMWMMMWMWMW |
| 精简 bridge review | WM |
| 普通 individual action | WWWWWWWMWWMWWWWMW |
| 普通 individual action 分类 | REPAIR ADVANCE ADVANCE REPAIR REPAIR REPAIR ADVANCE COVERED REPAIR REPAIR COVERED ADVANCE REPAIR ADVANCE REPAIR BLOCKED ADVANCE |
| 普通 fresh review | MMWMWWWMWW |
| 普通 fresh action | WWWWWWWMWW |
| 普通 fresh action 分类 | REPAIR ADVANCE REPAIR REPAIR ADVANCE ADVANCE REPAIR COVERED ADVANCE ADVANCE |

## 每组真实调用的累计用量与折算

每格为 token / USD。沿用 PTC12 比较口径，每百万普通输入 $8，缓存读 $0.40，缓存写 $10，输出 $40。此处没有使用 Luna 实价。总输入含缓存，推理包含在输出内。评审收到的事件摘要属于输入，评审自己未调用工具。规则和本地逻辑回归各类用量及价格均为零。失败行包括首次无键字母串的试跑。

耗时从 thread/start 发出到 turn/completed 返回，含建线程，不含启动常驻的 app-server。中位数及区间按请求计，不能把批次耗时除以样本量当作响应延迟。

| 组 | 请求 | 毫秒 p50 [min,max] | 总量 | 普通输入 | 缓存读 | 缓存写 | 总输入 | 输出 | 推理 | 调用源码 | 工具返回 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 格式失败 | 6 | 2443 [2215,3066] | 74224 / $0.1465984 | 15018 / $0.1201440 | 59136 / $0.0236544 | 0 / $0.0000000 | 74154 / $0.1437984 | 70 / $0.0028000 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 history output | 2 | 3853.5 [3812,3895] | 24414 / $0.2014560 | 24222 / $0.1937760 | 0 / $0.0000000 | 0 / $0.0000000 | 24222 / $0.1937760 | 192 / $0.0076800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 history context | 2 | 3840.5 [3740,3941] | 25886 / $0.2132320 | 25694 / $0.2055520 | 0 / $0.0000000 | 0 / $0.0000000 | 25694 / $0.2055520 | 192 / $0.0076800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 history review | 2 | 4392 [4009,4775] | 26212 / $0.2158400 | 26020 / $0.2081600 | 0 / $0.0000000 | 0 / $0.0000000 | 26020 / $0.2081600 | 192 / $0.0076800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 pairs output | 2 | 4213 [4194,4232] | 24256 / $0.2011520 | 24034 / $0.1922720 | 0 / $0.0000000 | 0 / $0.0000000 | 24034 / $0.1922720 | 222 / $0.0088800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 pairs context | 2 | 4335.5 [3891,4780] | 25410 / $0.2103840 | 25188 / $0.2015040 | 0 / $0.0000000 | 0 / $0.0000000 | 25188 / $0.2015040 | 222 / $0.0088800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 pairs review | 2 | 4385.5 [4255,4516] | 28454 / $0.2347360 | 28232 / $0.2258560 | 0 / $0.0000000 | 0 / $0.0000000 | 28232 / $0.2258560 | 222 / $0.0088800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 single review | 6 | 3555.5 [2373,4829] | 86541 / $0.7031760 | 86202 / $0.6896160 | 0 / $0.0000000 | 0 / $0.0000000 | 86202 / $0.6896160 | 339 / $0.0135600 | 239 / $0.0095600 | 0 / $0.0000000 | 0 / $0.0000000 |
| 精简 single review | 6 | 2733 [2353,3508] | 48918 / $0.3467488 | 42550 / $0.3404000 | 6272 / $0.0025088 | 0 / $0.0000000 | 48822 / $0.3429088 | 96 / $0.0038400 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 精简 history output | 2 | 4342 [4000,4684] | 20126 / $0.1175392 | 13406 / $0.1072480 | 6528 / $0.0026112 | 0 / $0.0000000 | 19934 / $0.1098592 | 192 / $0.0076800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 精简 history context | 2 | 3954.5 [3775,4134] | 21598 / $0.1789280 | 21406 / $0.1712480 | 0 / $0.0000000 | 0 / $0.0000000 | 21406 / $0.1712480 | 192 / $0.0076800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 精简 history review | 2 | 3998 [3826,4170] | 24642 / $0.1536672 | 17922 / $0.1433760 | 6528 / $0.0026112 | 0 / $0.0000000 | 24450 / $0.1459872 | 192 / $0.0076800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 精简 pairs output | 2 | 4273.5 [4205,4342] | 22668 / $0.1884480 | 22446 / $0.1795680 | 0 / $0.0000000 | 0 / $0.0000000 | 22446 / $0.1795680 | 222 / $0.0088800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 精简 pairs context | 2 | 4175.5 [4118,4233] | 23822 / $0.1480672 | 17072 / $0.1365760 | 6528 / $0.0026112 | 0 / $0.0000000 | 23600 / $0.1391872 | 222 / $0.0088800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 精简 pairs review | 2 | 4722.5 [4233,5212] | 24148 / $0.1506752 | 17398 / $0.1391840 | 6528 / $0.0026112 | 0 / $0.0000000 | 23926 / $0.1417952 | 222 / $0.0088800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 individual review | 17 | 2726 [2265,4130] | 225578 / $1.3434656 | 163482 / $1.3078560 | 61824 / $0.0247296 | 0 / $0.0000000 | 225306 / $1.3325856 | 272 / $0.0108800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 精简 bridge review | 2 | 2659 [2543,2775] | 16298 / $0.1314080 | 16266 / $0.1301280 | 0 / $0.0000000 | 0 / $0.0000000 | 16266 / $0.1301280 | 32 / $0.0012800 | 0 / $0.0000000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 individual action | 17 | 2670 [2218,8221] | 228017 / $1.5180688 | 184676 / $1.4774080 | 42752 / $0.0171008 | 0 / $0.0000000 | 227428 / $1.4945088 | 589 / $0.0235600 | 296 / $0.0118400 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 fresh review | 10 | 2490.5 [2051,4682] | 130502 / $0.6769120 | 80990 / $0.6479200 | 49280 / $0.0197120 | 0 / $0.0000000 | 130270 / $0.6676320 | 232 / $0.0092800 | 70 / $0.0028000 | 0 / $0.0000000 | 0 / $0.0000000 |
| 普通 fresh action | 10 | 2532 [2321,4269] | 130340 / $0.7514176 | 90656 / $0.7252480 | 39424 / $0.0157696 | 0 / $0.0000000 | 130080 / $0.7410176 | 260 / $0.0104000 | 87 / $0.0034800 | 0 / $0.0000000 | 0 / $0.0000000 |
| 合计 | 98 | 2787.5 [2051,8221] | 1232054 / $7.8319200 | 942880 / $7.5430400 | 284800 / $0.1139200 | 0 / $0.0000000 | 1227680 / $7.6569600 | 4374 / $0.1749600 | 692 / $0.0276800 | 0 / $0.0000000 | 0 / $0.0000000 |

## 给评审的内容

每个情景计算一次。用 o200k_base 逐字段计数，仅含原始字段字符串，不含键、JSON 标点、ETA、协议或指令。每格按普通输入折算，已与评审用量重叠。

| 组 | 事件摘要 | 目标 | 等待状态 |
|---|---:|---:|---:|
| history | 367 / $0.0029360 | 224 / $0.0017920 | 366 / $0.0029280 |
| pairs | 202 / $0.0016160 | 239 / $0.0019120 | 152 / $0.0012160 |
| fresh | 293 / $0.0023440 | 158 / $0.0012640 | 239 / $0.0019120 |
