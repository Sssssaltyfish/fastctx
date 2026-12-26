# PTC17 · 同一决策的交付时间对照

按批次、任务、种子、阶段与规范化后的公开信息配对。每个可判断阶段预先抽一次签，另一条会话取相反策略。实际是否触发提前交付与分组分开核对。按原分配计分，保留迟交、错误与多余操作。

预期 48 个随机化阶段，得到 23 对。主模型和辅助模型用量按整条轨迹计，见同批分项表。阶段共享前序产物，不假设各阶段统计独立。

| 条件 | 分配 | 数量 | 早返 | 合并 | 原地再等 | 及时动作 | 迟交 | 动作正确 | 产物正确 | 阶段通过 | 交付 p50 ms | 提交延迟 p50 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| merge | early | 12 | 12 | 0 | 12 | 0 | 0 | 12 | 12 | 12 | 18 | — |
| merge | defer | 12 | 0 | 12 | 0 | 0 | 0 | 12 | 12 | 12 | 10510 | — |
| wake | early | 11 | 11 | 0 | 0 | 11 | 0 | 11 | 11 | 11 | 16 | 3604 |
| wake | defer | 11 | 0 | 11 | 0 | 0 | 11 | 0 | 11 | 0 | 10499 | 13889 |

## 全部随机分配

按原定顺序统计所有阶段，包括计时异常或未进入预期等待的阶段。窗口内动作只说明提交时间，动作正确还要求选值和回执无误。阶段通过还要求计时有效。

| 条件与分配 | 数量 | 计时有效 | 及时动作 | 迟交 | 动作正确 | 产物正确 | 阶段通过 |
|---|---:|---:|---:|---:|---:|---:|---:|
| merge/early | 13 | 13 | 0 | 0 | 13 | 13 | 13 |
| wake/early | 11 | 11 | 11 | 0 | 11 | 11 | 11 |
| merge/defer | 13 | 12 | 0 | 0 | 13 | 13 | 12 |
| wake/defer | 11 | 11 | 0 | 11 | 0 | 11 | 0 |

## 实际交付与业务规则

正例表示首份结果到达后有独立动作。误唤是提前交付了可以等待的结果，漏唤是延后了可行动的结果。缺少预判、超时及规则无法匹配均按回退计。CHECK 表示内容尚未确定时保留提前交付。

| 组 | 工作流 | 阶段 | TP | 误唤 | 漏唤 | TN | 未分类 | 明确预判 | CHECK | 回退 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| bg | observatory | 6 | 2 | 4 | 0 | 0 | 0 | 0 | 0 | 0 |
| bg | pressroom | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| bg | cutover | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| bg | newsroom | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| bg | conservation | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| bg | lockfile | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| adaptive | observatory | 6 | 2 | 4 | 0 | 0 | 0 | 0 | 0 | 0 |
| adaptive | pressroom | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| adaptive | cutover | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| adaptive | newsroom | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| adaptive | conservation | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| adaptive | lockfile | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| merge | observatory | 6 | 0 | 0 | 2 | 4 | 0 | 0 | 0 | 0 |
| merge | pressroom | 6 | 0 | 0 | 3 | 3 | 0 | 0 | 0 | 0 |
| merge | cutover | 6 | 0 | 0 | 3 | 3 | 0 | 0 | 0 | 0 |
| merge | newsroom | 6 | 0 | 0 | 3 | 3 | 0 | 0 | 0 | 0 |
| local | observatory | 6 | 2 | 4 | 0 | 0 | 0 | 0 | 0 | 0 |
| local | pressroom | 6 | 3 | 1 | 0 | 2 | 0 | 0 | 0 | 0 |
| local | cutover | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| local | newsroom | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| local | conservation | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| local | lockfile | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| plan | observatory | 6 | 2 | 4 | 0 | 0 | 0 | 5 | 1 | 0 |
| plan | pressroom | 6 | 3 | 2 | 0 | 1 | 0 | 6 | 0 | 0 |
| plan | cutover | 6 | 1 | 1 | 2 | 2 | 0 | 6 | 0 | 0 |
| plan | newsroom | 6 | 3 | 3 | 0 | 0 | 0 | 6 | 0 | 0 |
| once | observatory | 6 | 2 | 3 | 0 | 1 | 0 | 1 | 0 | 5 |
| once | pressroom | 6 | 3 | 3 | 0 | 0 | 0 | 1 | 0 | 5 |
| post | observatory | 6 | 2 | 2 | 0 | 2 | 0 | 0 | 0 | 0 |
| post | pressroom | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 1 |
| post | cutover | 6 | 3 | 2 | 0 | 1 | 0 | 0 | 0 | 0 |
| post | newsroom | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 1 |
| post | conservation | 6 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 1 |
| post | lockfile | 6 | 3 | 2 | 0 | 1 | 0 | 0 | 0 | 2 |
| state | cutover | 6 | 3 | 2 | 0 | 1 | 0 | 5 | 1 | 0 |
| state | newsroom | 6 | 3 | 3 | 0 | 0 | 0 | 3 | 3 | 0 |
| link | cutover | 6 | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| link | newsroom | 6 | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| link | conservation | 6 | 3 | 2 | 0 | 1 | 0 | 0 | 0 | 0 |
| link | lockfile | 6 | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| schema | cutover | 6 | 3 | 2 | 0 | 1 | 0 | 2 | 0 | 4 |
| schema | newsroom | 6 | 3 | 2 | 0 | 1 | 0 | 2 | 0 | 4 |
| schema | conservation | 6 | 3 | 1 | 0 | 2 | 0 | 4 | 0 | 2 |
| schema | lockfile | 6 | 3 | 1 | 0 | 2 | 0 | 4 | 0 | 2 |
| pair | conservation | 6 | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| pair | lockfile | 6 | 3 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |

## 排除项

- m1/pressroom/1701/source flip evidence 0
- m1/pressroom/1701/source  not a complementary pair with identical visible evidence
