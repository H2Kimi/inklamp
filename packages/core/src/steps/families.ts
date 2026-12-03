import * as make from './index.ts'

// 算法名只与所属课程的术语搭配。独立的统称考点可以提供该算法组的各个变式。
const pageTopic = /^\s*(?:页面|页式存储)置换(?:算法)?\s*$/m
const scheduleTopic = /^\s*(?:进程|处理机)调度(?:算法)?\s*$/m
const treeTopic = /^\s*最小生成树(?:的?权值)?\s*$/m
const depreciationTopic = /^\s*(?:固定资产)?折旧(?:额)?(?:的?计算|方法)?\s*$/m

export const stepFamilies = [
  { family: 'subnet_address', label: '子网掩码与网络地址', keywords: [/(?<!变长)子网掩码|网络地址.{0,15}广播地址|广播地址.{0,15}可用主机数|^\s*子网划分\s*$/m], make: make.variantSubnetAddress },
  { family: 'subnet_allocation', label: '按需求划分子网', keywords: [/按.{0,12}(?:需[求要]|主机数).{0,6}划分子网|变长子网掩码|\bVLSM\b|子网划分|划分.{0,8}(?:个|大小不同的)子网/i], make: make.variantSubnetAllocation },
  { family: 'cidr_aggregation', label: 'CIDR 路由聚合', keywords: [/(?:CIDR\s*(?:路由|地址块?)?(?:汇总|聚合)|路由汇总|路由聚合|超网聚合)/i], make: make.variantCidrAggregation },
  { family: 'radix_conversion', label: '进制转换', keywords: [/进制(?:间的?|数的?)?转换|(?:二|八|十六|十)进制.{0,20}(?:转为|转换为|写成).{0,4}进制/], make: make.variantRadixConversion },
  { family: 'signed_encoding', label: '原码、反码与补码', keywords: [/原码|反码|补码/], make: make.variantSignedEncoding },
  { family: 'truth_table', label: '逻辑真值表', keywords: [/真值表/], make: make.variantTruthTable },
  { family: 'logic_simplification', label: '逻辑式化简与最简与或式', keywords: [/卡诺图.{0,12}化简|化简.{0,12}卡诺图|最简与或式|逻辑(?:表达式|函数|式)(?:的)?化简/], make: make.variantLogicSimplification },
  { family: 'page_fifo', label: 'FIFO 页面置换', keywords: [pageTopic, /(?:FIFO|先进先出).{0,20}(?:置换|缺页)|(?:置换|缺页).{0,20}(?:FIFO|先进先出)/i], make: make.variantPageFifo },
  { family: 'page_lru', label: 'LRU 页面置换', keywords: [pageTopic, /(?:LRU|最近最[少久]使用|最近最久未使用).{0,20}(?:置换|缺页)|(?:置换|缺页).{0,20}LRU/i], make: make.variantPageLru },
  { family: 'page_opt', label: 'OPT 页面置换', keywords: [pageTopic, /(?:\bOPT\b|最佳|最优).{0,12}(?:页面置换|置换算法)|页面置换.{0,20}\bOPT\b/i], make: make.variantPageOpt },
  { family: 'schedule_fcfs', label: '先来先服务进程调度', keywords: [scheduleTopic, /先来先服务|FCFS.{0,15}调度|调度.{0,15}FCFS/i], make: make.variantScheduleFcfs },
  { family: 'schedule_sjf', label: '短作业优先调度', keywords: [scheduleTopic, /短作业优先|SJF.{0,15}调度|调度.{0,15}SJF/i], make: make.variantScheduleSjf },
  { family: 'schedule_priority', label: '优先级进程调度', keywords: [scheduleTopic, /优先(?:级|数).{0,8}调度|进程调度.{0,8}优先级/], make: make.variantSchedulePriority },
  { family: 'schedule_rr', label: '时间片轮转调度', keywords: [scheduleTopic, /时间片轮转|\bRR\b.{0,8}调度|进程调度.{0,8}\bRR\b/i], make: make.variantScheduleRr },
  { family: 'banker_sequence', label: '银行家算法安全序列', keywords: [/银行家算法|进程.{0,10}安全序列/], make: make.variantBankerSequence },
  { family: 'sort_bubble', label: '冒泡排序', keywords: [/冒泡排序|起泡排序/], make: make.variantSortBubble },
  { family: 'sort_selection', label: '选择排序', keywords: [/选择排序/], make: make.variantSortSelection },
  { family: 'sort_insertion', label: '直接插入排序', keywords: [/插入排序/], make: make.variantSortInsertion },
  { family: 'sort_quick_partition', label: '快速排序的一次划分', keywords: [/快速排序|快排.{0,8}(?:一趟|划分|分区)/], make: make.variantSortQuickPartition },
  { family: 'sort_shell', label: '希尔排序', keywords: [/希尔排序|Shell\s*排序/i], make: make.variantSortShell },
  { family: 'binary_search_comparisons', label: '二分查找比较次数', keywords: [/(?:二分|折半)查找/], make: make.variantBinarySearch },
  { family: 'hash_linear_probe', label: '哈希表线性探测', keywords: [/^\s*线性探(?:测|查)(?:法|再散列)?\s*$/m, /(?:冲突|哈希|散列).{0,32}线性探(?:测|查)|(?:哈希|散列)表.{0,24}平均查找长度/], make: make.variantHashLinearProbe },
  { family: 'dijkstra_trace', label: 'Dijkstra 最短路径', keywords: [/\bDijkstra\b|迪杰斯特拉|戴克斯特拉/i], make: make.variantDijkstraTrace },
  { family: 'mst_prim', label: 'Prim 最小生成树', keywords: [treeTopic, /\bPrim\b\s*(?:算法|最小生成树)|普里姆算法|最小生成树.{0,16}\bPrim\b/i], make: make.variantMstPrim },
  { family: 'mst_kruskal', label: 'Kruskal 最小生成树', keywords: [treeTopic, /\bKruskal\b\s*(?:算法|最小生成树)|克鲁斯[卡克]尔算法|最小生成树.{0,16}\bKruskal\b/i], make: make.variantMstKruskal },
  { family: 'tree_traversal', label: '二叉树遍历', keywords: [/二叉树.{0,10}(?:遍历|前序|先序|中序|后序)|(?:前序|先序|中序|后序)遍历/], make: make.variantTreeTraversal },
  { family: 'attribute_closure', label: '属性闭包', keywords: [/属性集?的?闭包|函数依赖.{0,35}求.{0,15}闭包/], make: make.variantAttributeClosure },
  { family: 'candidate_keys', label: '关系模式的候选码', keywords: [/候选(?:码|键)/], make: make.variantCandidateKeys },
  { family: 'normal_form', label: '数据库范式判断', keywords: [/^\s*范式(?:判断|判定)\s*$/m, /(?:关系模式|数据库)范式判[断定]|(?:最高|第[一二三])范式|\b(?:BCNF|[123]NF)\b/i], make: make.variantNormalForm },
  { family: 'journal_entry', label: '会计分录', keywords: [/会计分录|借贷分录/], make: make.variantJournalEntry },
  { family: 'depreciation_straight_line', label: '直线法折旧', keywords: [depreciationTopic, /(?:直线法|平均年限法|年限平均法).{0,12}折旧|折旧.{0,12}(?:直线法|平均年限法|年限平均法)/], make: make.variantDepreciationStraightLine },
  { family: 'depreciation_double_declining', label: '双倍余额递减法折旧', keywords: [depreciationTopic, /双倍余额递减法/], make: make.variantDepreciationDoubleDeclining },
  { family: 'depreciation_years_sum', label: '年数总和法折旧', keywords: [depreciationTopic, /年数总和法|年限合计法/], make: make.variantDepreciationYearsSum },
] as const
