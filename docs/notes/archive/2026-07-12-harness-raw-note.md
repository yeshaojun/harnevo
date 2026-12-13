---
title: "harness工程"
author: "Mr_绍君"
date: "2026-08-12"
---

### 1.为什么需要harness架构？

传统Framework架构在面对复杂任务时灵活性非常低，因为早期的模型缺乏强大的逻辑规划和工具调用能力，于是开发了各种链（chain）和有向无环图（DAG）的框架。

在这些框架中，逻辑是硬编码的，架构是静态的，而真实世界的故障排查是千变万化的，只能不断地打补丁，适应性也不强。



随着大模型的发展，其本身剧本了极强的规划能力，你只需要给它一个上下文，并告诉它能用的工具，它就能自主的推导出下一步该干什么，而不需要人去规定。

所以harness(驾驭工程)应运而生，它不再是一个定义业务逻辑的图结构，**而是一个极简的，动态的运行时环境。**

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607121205%2Fgetnotes_img_1a94c49cc022f5488PBeKIzU.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=4c9C%2F7p5ZCyBx%2FhaqxhrWc9aU5o%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

3个特点： **1.控制反转（ 业务流程的控制权由大模型事实推理和规划）；2.防线前移（大模型会扩散，所以可能犯错和搞破坏，因此Middleware（防破坏）， compactor(防止内存被撑爆)）；3.状态透明（循环只依赖一个单一的数据结构，也就是不断累加的context消息列表，没有任何其他的树节点和节点变量）**

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607121210%2Fgetnotes_img_1a94c4f000328fb06YmdiTYY.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=VKIJv%2BuS%2BqhhxPj83Vo5MO5RqtU%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

### 2.如何设计Loop?

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607121441%2Fgetnotes_img_1a94cdc100328fb0TNK4jUjm.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=Ib%2FYtSAo8Fn87d0GYpLfRd3cjiw%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

也就是说只要有工具调用请求，这个loop就会一直循环下去。而每次组装prompt到追加观察结果，我们称之为一Turn(轮次)

在Claude code等顶级架构找那个，Loop有这几个鲜明的特征：

**1.极度纯粹，没有预设分支：循环中没有业务逻辑。全凭模型决定走向**

**2.不设硬性的最大步骤限制：不做生硬的截断，而是依赖context**

**3.上下文是唯一的记忆载体： 在这个循环中，数据会像滚雪球一样不断累加，记录下每一次的思考，动作和观察结果**

```
go-tiny-claw/
├── cmd/
│   └── claw/
│       └── main.go          # 测试入口：将挂载 Mock 组件运行 Main Loop
├── internal/
│   ├── engine/              # 【核心引擎层】
│   │   └── loop.go          # 本讲核心：Main Loop 逻辑
│   ├── provider/            # 【模型适配层】
│   │   └── interface.go     # LLM Provider 接口定义
│   ├── schema/              # 【公共数据结构】
│   │   └── message.go       # 统一的消息与工具调用类型定义
│   └── tools/               # 【工具与执行层】
│       └── registry.go      # 工具注册与分发接口
├── go.mod
└── README.md
```

### 慢思考与自省

大模型的本质是预测，所以它天然就是一个快思考的系统。面对复杂任务，他不会把中间推理过程先生成，然后执行，它更倾向于一口气把答案生出来。（**当工具可用时，模型倾向于快速采取行动，而不是深入思考**）

那能不能靠提示词呢？比如说你一步步的来；请先规划；

**理论上可行，但是大模型往往会无视这句话。**



harness的方案是： **机制决定行为。**

每次大模型请求之前，harness引擎会先发起一个不带任何工具schema的纯文本请求，让模型先输出一段深度推理和规范。然后再将这段推理加到上下文中，然后发起第二次带工具的请求，让它执行。（Two-stage ReAct）

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607121458%2Fgetnotes_img_1a94cec98032f548sBonGa1x.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=VOxzH0SxukWpiPwcCvleKEGRhmc%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

Provider层的核心职责，就是当一个**同声传译员。**当Main Loop 发起推理请求时，Provider需要将内部干净的Schema.Message历史记录，翻译成各大厂商SDK所要求的那种晦涩，嵌套极深的请求体；而当大模型API返回后，Provider又必须将厂商特有的ToolUseBlock或FunctionCall结构，精确地反向翻译会内部的schema.Message

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607122151%2Fgetnotes_img_1a94e6f24022f548jgvGEBMD.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=%2FDC6Ry8t6i55TUkvdVhBbTJZu08%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

**自适应推理：** 在任务复杂的时候，自动开启思考模式，而当遇到简单任务，则应该直接行动，这种动态分配算力的思想，正是目前agent开发领域前沿的Adaptive Reasoning（自适应推理）



### 如何设计工具模块？

在harness的理念中，Main Loop 永远是“瞎子”和“聋子”。它不应该知道bash命令怎么调，也不应该知道read_File需要什么参数格式。他只负责维护上下文，并将模型吐出来的json字符串丢给执行层。



因此Tool Registry扮演了一个及其关键的”集线器（hub）”和路由器（Router）的角色，具体来说：

**1.动态挂载：** 允许开发者在引擎启动时，随时随地的向系统插拔新的工具实现

 **2.描述暴露：**在每次向大模型发起推理前，Registry负责把当前所以已挂载工具的名称，描述，以及JSON Schama 打包成列表，交给Provider翻译给大模型听

**3.路由分发与执行：**大模型决定调用某个工具，并吐出一串 JSON 参数（ToolCall）时，Registry 负责找到对应的函数，把 JSON 丢给它执行，最后将结果封装成统一的 ToolResult 返回给 Main Loop。

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607122208%2Fgetnotes_img_1a94e7f340328fb0aTIjXQKg.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=gKiPHFQ7dt3EQF9S1UwS0heZLA4%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

**在工具中，有一个极其重要的防御底线思维： 容错与截断**

在大模型调用中，token就是金钱，context就是生命线，如果放任大模型读取超大文件，不仅费钱，还会导致上下文爆炸，因此工程的真谛在于：**绝不把系统的安全性寄希望于大模型的理智，而是在底层的工具实现中强制兜底。**

成熟的方案是什么？

**工具输出卸载：**工业级harness的主流做法是在工具执行层实现输出卸载策略——当文件或命令输出超出阈值时，harness自动将完整内容写入磁盘临时目录，并向模型返回一段“头部预览 + 尾部预览 + 文件路径”的引用摘要，例如：“文件过长（共 5000 行，已卸载至<path>）。以下为首尾预览，如需完整内容请调用 read_file('')。” 通过这种方式，既保留了模型的决策依据，又倒逼其按需局部读取。

**结合全局 Context Compaction：** 即使我们在单工具内通过卸载策略放宽了读取限制，在引擎的全局层面，工业级 Harness 依然在 Main Loop 中设有上下文窗口监控机制。当 Token 使用量接近模型上下文窗口的预设阈值（通常为 75%~98%）时，Harness 会触发 Compaction——对历史会话进行压缩（策略有多种，比如智能摘要等)，保留架构决策、未解决的 Bug 等高价值信息，裁剪冗余工具输出，使 Agent 得以在不丢失关键上下文的前提下继续长时运行

### **openClaw最简工具集法则与YOLO执行哲学：**

大量的工具和mcp会带来三个致命的后果：

**1.极高的成本与延迟：** 每次回答都要度大量的前置工具描述，api请求的时间和成本呈指数级上升。

**2.注意力分散：** 大模型核心的机制就是注意力，工具描述越多，大模型对核心任务指令的注意力就越弱，它非常容易发生幻觉。

**3.无尽的适配维护：**每加一个特定的专用工具，就要维护一套繁琐的代码



而顶尖的harness工程则是**回归操作系统的本质，**当agent跑在本地工作区时，它面对的环境就是操作系统的终端和文件系统。我们完全不需要为 git、grep、npm 单独写工具，因为操作系统里已经有了一个终极接口——Shell（Bash）

在OpenClaw的极简哲学中，只需要提供4个基础工具：（把底层操作系统的能力还给大模型，用大模型的自然语言驱动bash,这才是agent工具的使用形态）

1. [read](http://1.read): 读取文件内容

2. write创建文件或者完全覆盖
3. edit 精准的局部代码替换
4. bash: 在当前工作区执行任意shell命令

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607122231%2Fgetnotes_img_1a94e94cc002f548SUMK6uCv.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=V0VO%2Fdo0%2BJ7sRuO%2BIqfkzHwZNFg%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

**YOLO哲学：放弃本地“安全剧场”（**安全剧场：过度前置安全校验，但是真正帮助有限的做法**）**

而OpenClaw 奉行的是YOLO 模式：默认全权信任，直接在工作区（WorkDir）中执行。如果真的出了错，交给 Git 去回滚。当然在上线应用中，会引入严格的human-in-the-loop人工审批。



驾驭的几个底线：1.time budgeting(时间预算与超时控制)；2.执行绑定的工作区目录；3.错误原样回传（self-correction）;4.长度截断保护

这就是驾驭工程的真谛：对大模型的业务意图给予最高自由度的 YOLO 信任，但在底层资源分配和运行边界上施加最冷酷的物理拦截。



### **容错的艺术**

write_file工具会重新生成，非常耗token而且在长文本生成中极易发生截断和引入语法错误。如果用bash，大模型需要写极其复杂的sed和awk正则表达（大模型在处理包含特殊转义字符的多正则表达式时，翻车率高达80%以上）。

因此大模型需要一个edit_file工具（外科手术刀）



大模型经常会犯一种极其顽固的错误—**格式幻觉。**

假设原始代码（带有8个空格的缩进），大模型返回的数据中，为了节省字数或受限于内部的注意力机制，它吐出来很可能是去掉了缩进的。此时如果用精确匹配，会不知道数据，然后一直重试，最终陷入死循环。



那么顶级引擎，比如claude是如何处理的呢？答案是： **把容错坐在底层工具里，吸收大模型的误差。（**不再要求精确匹配，而是**）**

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607131542%2Fgetnotes_img_1a9525b34002f548ITmSkGak.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=qb0E1A73PGytZXEOlhk0z8yZn7Y%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

**级别1:**最快最全的精确匹配

**级别2:** 解决不同操作系统换行符导致的幻觉

**级别3:**忽略整个代码块 首位的多余空行

**级别4（核心方案）:** 将old_text和原始文件都按行切分，去掉每一行的首位空格（消除缩进差异），然后再进行对比

**最关键的安全底线是“唯一性校验”：**模糊匹配可能会导致匹配到代码里多个相似的片段。如果匹配结果 > 1，工具绝对不能盲目替换，而是必须抛出错误，要求大模型提供更多的上下行代码以精确定位。



### 工具的并发调用：我们到底学不需要并行？

> claude code的做法是基于一个强有力的独立性假设：如果大模型在同一个Turn(单次Response)中并行下方了多个工具调用，harness引擎必须假设这些调用是互不依赖的，互相独立的。引擎应当无脑的执行他们。因为大模型在经过大量的RLHF（基于人类反馈的强化学习）微调后，它非常清楚：如果有抢险后依赖的报错，必须分为两个Trurn来完成。

哪怕大模型犯傻，在同一个turn里下发了存在依赖的工具导致报错，也属于规划问题，直接原样回传，会让模型在下一轮自己吸收教训，改为分布执行。

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607141011%2Fgetnotes_img_1a9566b08022f548IQzTR9X4.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=TDJ1LLD3QjDoIOuL4Td1y5IPn1I%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

如果大模型在同一个Turn中，生成了两个针对同一个文件的调用：一个读文件，一个写文件，或者两个写文件，这必然会导致物理文件层面的Data Race（数据竞争），那如何解决呢？



一个可行的方案是引入一种“基于文件路径的细粒度锁”（File-path baed Murex）策略，使用sync.map为每个文件维护一把读的RWMUtex，当然前提是所有协程必须严格遵守“先获锁，后操作文件“的规范，RWMutex 才能将并发的文件 I/O 序列化，从而消除 Data Race。

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607141027%2Fgetnotes_img_1a9567a50012f5481ggXFDPK.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=4JU5bYMKUGc950QBPCiIqGwsdc8%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

然后RWMutex只是必要条件，而非充分条件。它解决的是同一时刻的互斥性问题，却无法保证跨操作的顺序语义：

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607141326%2Fgetnotes_img_1a957227804292e8BR50OesF.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=vdfTC1cy3AU3jSFl4Be7u0apcYk%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

从任务的视角看，与其在引擎底层用复杂的锁机制去修补语义漏洞，不如从源头约束并发的适用场景。一般真实复杂的长任务，执行过程天然呈现两个阶段：

1.探索阶段： AI模型发起read_file， list_dir, grep等工具调用，这些操作彼此完全独立，无顺序依赖，是并发加速的黄金场景。

2.执行阶段：模型依据探索结果，开始edit， write执行命令等，这些写操作之间一般有数据以来合顺序约束，强行并发弊大于利

因此一个更健壮的harness并发策略可以是：**由harness引擎在分发toolCall批次时，检查本批次是否全部为只读工具调用，若是，则启用并发；若批次中存在任何写操作，则退化为顺序执行。**

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607141446%2Fgetnotes_img_1a9576ce80a2f548aAg3aKMR.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=cJvxP%2FF%2B6g%2F2pi8IsbyiuvnnXGM%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

### 提示词组装

为了让AI变聪明，很多人会陷入一个误区：把团队的架构规范，GIT提交流程等全塞进巨大的字符串变量里。这种作为称为“面条提示词”，它必然会导致严重的上下文膨胀。



在传统开发思维中，Prompt 往往被视为发给 API 的一个文本常量。但在工业级 Harness 驾驭工程中，**System Prompt 被视为大模型运行时的操作系统内核（Kernel），它必须是模块化“编译”和“动态链接”的。**



顶级的引擎（OpenClaw）给出一个极其优雅的分层加载策略：

**1.极简内核：** 引擎代码里只硬编码最基础的身份认知，交互模式。

**2.工作区守则：**状态外部化，引擎读取用户工作区根目录下的Agent.md文件，这个文件由人类维护，声明当前项目的专属架构和规范。

**3.技能外挂：**特定领域的知识包（SOP）。它们以独立的目录和文件形式存在，按需提供给智能体。

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607221430%2Fgetnotes_img_1a9818e50012f548MVBqUhrc.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=PaVFPLyyysVbfk39GRzHVqzXxTc%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

### **会话管理：**

promptComposer(动态提示词组装器)让agent拥有了阅读项目专属规范（AGENT.md）和外挂技能（Skills）的能力。

**1.多端并发场景下的session物理隔离**

在底层架构上，**session本质上是一块被隔离的上下文内存空间。**

我们必须引入一个全局的 SessionManager。当请求到来时，Manager 根据请求的来源（如终端目录哈希、飞书 ChatID、微信 OpenID）分配或唤醒对应的 Session 实例。每个 Session 实例内部维护自己的历史消息队列，并通过sync.RWMutex（读写锁）保证并发安全。



**2.working Memory(短期工作记忆)的边界**

在顶级的 Harness 工程中，系统会维护一个长期的 Session 历史池，但在真正向大模型发起推理（Generate）时，系统只会截取最近 N 轮对话作为 Working Memory，再结合 System Prompt 拼装出当次的请求。

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607281638%2Fgetnotes_img_1a9a1a9d001232f0qjxDTElw.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=EW3qzGuokG2RVBYscKF5fVz53ak%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607281638%2Fgetnotes_img_1a9a1aa7c02293f06OPCEBdU.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=ANDvPrjbXoWbZ1BYw6lIHUqA8mA%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607282145%2Fgetnotes_img_1a9a2c98c022f728eTFhMEHs.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=KX1Hfw6NlSqr988M05n7hEzGuME%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

### **突破内存：基于阶梯降级的Context Compaction策略**

在驾驭工程中，有一条不可动摇的铁律：如果大模型是 CPU，那么 Context Window（上下文窗口）就是极其昂贵且容量受限的 RAM（内存）。物理防御（防止内存溢出 OOM）的优先级，永远高于业务逻辑（短期记忆的完整性）。



遇到上下文超限，为什么不能简单粗暴地清空长历史？

因为大模型的ReAct(reason + Act)循环，解决复杂问题，依赖的是连贯的长程逻辑链。（如果直接把调用结果删了，会出现致命的上下文断层）

驾驭工程中，处理内存压力必须采用“”阶梯降级”策略，也就是**丢弃冗余的数据（释放物理内存），但死死抱住意图和逻辑链。**



一种解法：，

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607282159%2Fgetnotes_img_1a9a2d6e002293f0DO3j8WUh.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=k1TteXLFHGwshsXn96wKWvakZa0%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607282206%2Fgetnotes_img_1a9a2de04012f728pIW0TTZ0.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=U75GEI3R468VX3YdYnHM4JMSehY%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

目前工业界和学术界的前言做法是什么？

**1.大模型摘要压缩：**当历史记录逼近水位时，后台会一步调用一次成本较低的模型，将过去的几十条记录浓缩为一份几百字的“剧情提到”，并用它替换掉原来的长历史。这能最大限度地保留关键语义，但缺点是增加了 API 成本和延迟，且摘要模型本身可能产生“幻觉遗漏”。

**2.自适应检索增强：**借鉴操作系统的虚拟内存分页机制。agent会将长历史日志分块灌入本地的向量数据库（vectorDB），上下文里只保留摘要。当大模型在后续的推理中需要查看细节时，主动调用类似search_memory的工具将相关片段"换入"上下文。

**3.大语言模型原生进化：**随着模型底座能力的飙升，支持的上下文窗口进一步增大，“大力出奇迹”正在成为可能。未来，我们获取不再需要写复杂的compactor,而是直接将几个G的日志全量扔给模型。

总结一下：

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607282226%2Fgetnotes_img_1a9a2effc02232f0xbOXOULK.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=iTlRWHD0l1PHF2K4Z6H0BBVn%2FfM%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

### 记忆沉淀

context compactor（上下文压缩）相当于一个强健的“内存回收机制”，确保agent短期存活问题，但是一个长任务可能经过成百上千次循环，经过不断的压缩，大模型很快就会产生长程失忆症。



在顶级Agent框架中，采用Externalized State（状态外部化）与基于纯文件系统的持久化记忆。

因为agent具备read_file, edit_file等能力，所以可以将状态直接写在本地文件里，通过读两个约定俗成的文件来完成。

1. PLAN.md： 用于存放宏大的架构设计，重构思路和全局约束
2. [TODO.md](http://2.TODO.md) : 用于存放细颗粒度的待办事项列表和当前进度

为什么文件系统记忆法（File-based Memory）是比较好的方案？

![image](https://get-notes.umiwi.com/get_notes_prod%2F202608111424%2Fgetnotes_img_1a9eb009c0d2fb08FDNejwFp.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=VEbri%2FxHfj%2F252ExoH10zryk0Qw%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

**驾驭工程中容易遇到的坑：**

大模型不知道自己所处的环境并非真实的bash交互式终端，一旦它调用了阻塞性命令，如果引擎没有兜底，它就会陷入死寂；如果引擎强杀了进程，它又会在下一轮继续执行。



驾驭工程中的慢思考，和plan mode是否是同一回事？

plan mode是宏观导航：它解决的是战略方向问题，配合PLAN.md和TODO.md等外部记忆文件，它保证agent在跨越数十个turn长跑中，不会因为上下文压缩导致失忆而跑偏。

thinking phase是微观手术刀：它解决的是推理跳步的问题，哪怕 Agent 已经在 [TODO.md](http://TODO.md) 里写好了要重构代码，如果没有每一轮的慢思考约束，它依然可能在选择具体实现路径时走捷径——例如跳过对边界条件的验证，或者在多个可行方案中不加权衡地选择第一个。它是注入在大脑神经元里的"短期推理纠偏"



在驾驭工程中，不必要每一轮都开启慢思考，而是应该引入动态算力分配，触发条件有两个：

**宏观触发：**当外部记忆文件（[PLAN.md](http://PLAN.md)）检测到任务目标发生变更时，在下一个 Turn 开始前开启慢思考，重新校准执行策略。

**微观触发：**当某个工具调用返回了非预期的结果（Error 或与预期严重偏差的输出）时，在当前 Turn 内动态开启慢思考，对局部异常进行推理后再决定下一步动作。



在驾驭工程中，工业级agent的记忆通常被设计为严密的多层体系。

**1.短期工作记忆：** 最近N轮的会话消息

**2.任务级状态记忆：** PLAN.md和TODO.md， 伴随具体任务的生灭，任务结束自动归档

**3.情景记忆沉淀池：** 在openClaw的底层实现中，引擎会在工作区的memory目录下，按日期自动生成日志文件，同时维护一份汇总长期事实，偏好和关键决策的MEMORY.md。每当要触发压缩之前，会自动触发一个静默轮次，将当前会话中尚未落盘的重要信息写入记忆文件，防止山下文丢失。

**4.长程记忆检索：**当用户提出跨越周期的历史性问题时，Agent会自动调用memory_search工具，从上述的情景记忆中大海捞针，精确提取过去的经验，再拼接回当前的working Memory中。其底层采用混合检索的策略，同时运行向量搜索和BM25关键词搜索（用于精确匹配ID， 错误字符串， 配置键名等）并将两路结果合并排序。Embedding 向量由 OpenAI、Gemini、Voyage、Mistral 等提供商生成，开箱即用；也可使用本地模型实现完全离线的语义检索



### **错误自愈：**

大模型在执行具体的微观任务时，经常会踩坑，比如文件找不到，代码编辑报错等。面对这些错误错误大模型往往是陷入盲目的试错，要么是直接放弃任务。



这在驾驭工程中被称为：“报错信息的不可操作性”，需要引入一项底层机制：**上下文感知的ErrorRecovry（错误自愈）提示模版注入。**也就是说，我们要让底层引擎在捕捉到错误时，不再只是冰冷的陈述报错，而是化身为一位“资深导师”，直接把“锦囊妙计”塞进上下文中，引导大模型走向正确的自救道理。



如果没有外力干预，大模型往往会遵循“最小阻力路径”，比如直接报错，或者瞎猜一个，直接返回给用户。

顶级harness引擎深刻的认识到： **当工具调用失败时，仅仅返回原始的Error Log是远远不够的，必须基于当前的工具和错误类型，向Context中注入带有强烈倾向性的恢复建议。**

![image](https://get-notes.umiwi.com/get_notes_prod%2F202608111542%2Fgetnotes_img_1a9eb4940012fb084GzwJuiU.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=DPGRTt1cLTaqVUK%2BvfRWHvkKH6Y%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

**在真实生产环境中，依赖模糊的中文报错字符串去进行逻辑分支控制，是及其脆弱的反模式。**(如果底层工具的报错信息稍微改了一个字，整个自愈机制就会失效)

工业级的优秀实践是：底层工具（如 read_file）在遇到 [os.Open](http://os.Open) 失败时，抛出的是基于 C API / Unix 原生的标准系统错误，如 no such file or directory 或 permission denied（这些 POSIX 标准极其稳定）。或者在 Tool Registry 层，定义一套严谨的领域错误码（Domain Error Codes），如 ERR_FILE_NOT_FOUND、ERR_EDIT_FUZZY_MATCH_FAILED。大模型不仅收到报错文本，还能在上下文中看到错误码。

```
// internal/context/recovery.go
package context

import (
    "fmt"
    "strings"
)

// RecoveryManager 负责在工具执行失败时，根据报错特征分析并注入恢复建议
type RecoveryManager struct{}

func NewRecoveryManager() *RecoveryManager {
    return &RecoveryManager{}
}

// AnalyzeAndInject 接收原始报错，匹配已知特征模式，返回增强后的报错信息
func (rm *RecoveryManager) AnalyzeAndInject(toolName string, rawError string) string {
    var hint string

    // 我们使用相对稳定的英文系统级报错关键字，或者我们自己手写的工具内部固定报错格式
    lowerError := strings.ToLower(rawError)

    switch toolName {
    case "edit_file":
        // 匹配我们在 07 讲中手写的 fuzzyReplace 的固定报错抛出
        if strings.Contains(rawError, "在文件中未找到 old_text") || strings.Contains(rawError, "找不到该代码片段") {
            hint = "你提供的 old_text 与文件当前内容不一致，或者缺少必要的缩进。请先使用 `read_file` 工具重新读取该文件，获取最新、准确的内容后，再重新发起编辑。"
        } else if strings.Contains(rawError, "匹配到了多处") || strings.Contains(rawError, "提供更多上下文") {
            hint = "你的 old_text 不够具体，命中了多个相同代码块。请在 old_text 中增加上下相邻的几行代码，以确保替换的唯一性。"
        }

    case "read_file", "write_file":
        // 匹配 Go 原生 os 包抛出的 POSIX 标准错误
        if strings.Contains(lowerError, "no such file or directory") {
            hint = "路径似乎不正确。请不要凭空猜测，先使用 `bash` 执行 `ls -la` 或 `find . -name` 命令查找正确的目录结构和文件名。"
        } else if strings.Contains(lowerError, "permission denied") {
            hint = "你没有权限操作该文件。请检查工作区限制，或者思考是否需要修改其他文件。"
        }

    case "bash":
        if strings.Contains(lowerError, "command not found") {
            hint = "系统中未安装该命令。请先思考：是否有替代命令？或者你需要先编写脚本进行安装？"
        } else if strings.Contains(rawError, "超时") || strings.Contains(rawError, "DeadlineExceeded") {
            // 匹配我们手写的 30s context.WithTimeout 报错
            hint = "该命令执行被超时强杀。如果它是一个常驻服务（如 server 或 watch），请将其转入后台执行（例如使用 `nohup ... &`），不要阻塞主线程。"
        } else if strings.Contains(lowerError, "syntax error") {
            hint = "Bash 语法错误。请检查引号转义或特殊字符，确保命令在终端中可直接运行。"
        }
    }

    // 如果没有匹配到特定特征，原样返回原始错误；
    // 如果匹配到了，拼接成强有力的、带有浓厚“系统指导意味”的行动指南。
    if hint == "" {
        return rawError
    }

    return fmt.Sprintf("%s\n\n[系统救援指南]: %s", rawError, hint)
}
```

这样我们可以在底层建立一个**自动分诊与纠偏体系。** 



具体的方案总结：

**化被动为主动**：传统的框架在工具报错时是被动的，它们把修复的希望寄托在 LLM 本身的先验知识上。而 Harness 则化被动为主动，直接通过底层的分类器给出具体的行动建议。

**善用工具组合拳**：大模型往往不知道失败后应该调用什么工具来解决问题。我们在锦囊中明确提示“先使用 read_file”“先使用 bash ls”，这实际上是在向模型传授我们沉淀的高级排障 SOP。

**极简的实现：**实现这一套自愈系统，我们仅仅在 loop.go 中插入了一行字符串拦截拼接代码。核心的控制流依然保持已有的清晰。



### 行为干预：防止agent陷入死循环的sysytem Reminders机制

大模型在长任务中，会进入**Doom loop（死循环）**或者Exploration Spiral **(探索螺旋)。** 

导致死循环的真正原因，是驾驭工程中极具挑战性的两大模型行为陷进：

**1.上下文内容分布偏移：**当模型连续几次遇到同一个Error时，上下文末尾会堆积大量结构相似的错误信息。这些高度重复的token在内容分布上占据了绝对主导，使得模型的下一步生成被这些近期输入的强力牵引，表现出“只想解决眼前报错”的行为倾向。并非注意力机制本身发生了结构性故障，而是输入内容的分布决定了输出的走向。

**2.近因偏差；**当关键信息位于长上下文的头部或中部时，模型对其的相应权重会显著低于位于上下文末尾的信息。即 Lost in the Middle 效应）。相比于写在上下文最顶端、长达数千字的、泛泛而谈的系统规则，模型更倾向于对距离它最近的输入（即刚刚返回的那个 ToolResult 报错信息）做出强烈反应。



**System Reminders（运行时提醒）**：要让大模型清醒过来，不能指望远在天边的System prompt, 必须在其做决定的前一刻，也就是发起即将下一次LLM推理的地方，**将高优先级的指令伪装成最新的一条User Message**，直接怼进去。

![image](https://get-notes.umiwi.com/get_notes_prod%2F202608111708%2Fgetnotes_img_1a9eb9aac0a2d948wAeXC7mT.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=pb4a0E61dbP4uCUREbp%2BpnBsOBM%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

具体来说，可以在Main Loop的尾部，添加一个**事件探测器，对工具的调用特征进行分析，寻找危险的重复模式。**

```
你似乎陷入了死循环。你刚刚连续 %d 次使用相同的参数调用了 '%s' 工具，并且都失败了。请立即停止这种无效的重试！你的注意力被当前的报错过度吸引了。你需要：1. 停止猜测参数。跳出当前的局部思维。2. 彻底改变你的策略。3. 如果你确实无法通过系统工具解决当前问题，请直接结束任务并向用户说明你需要什么人工帮助，而不是继续盲目消耗 API 资源尝试。
```

###   
防御纵深：利用middleware实现高危命令拦截与飞书人工审批

在驾驭工程中，安全性不能依赖于大模型的“理智”，更不能寄希望于提示词的约束，而是必须在底层执行节点上，构筑一道坚不可摧的物理防线。

![image](https://get-notes.umiwi.com/get_notes_prod%2F202608111740%2Fgetnotes_img_1a9ebb7dc022fb0887o5Xzc3.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=eaPoVjrHoRuI9Iv0HErONhh6%2B7Q%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

优秀的harness引擎采用Middleware/Hook模式

1.统一拦截点：在 Registry 接收到大模型的 ToolCall 请求后，但在真正调用底层 tool.Execute() 之前。

2.审批通道：检测到高危操作（如 bash 匹配到了 rm、sudo 等黑名单正则）时，Middleware 会阻塞当前的执行协程。

3.Human-in-the-loop： 

4.放行或阻断： 

###  任务委派：subagent

在一个长任务中，哪怕有压缩机制，大模型依然需要在一轮轮的ReAct循环中，使用read_file翻阅成百上千个文件，在漫长的探索中，主线程的上下文会被大量的尝试，报错，无关的代码片段塞满。



在hanress驾驭工程中，突破单体大模型能力天花板的解法，就是**任务委派与多智能体架构。**让agent可以根据需要，随时随地的拉起一个受限隔离的“子智能体去帮他干活”。

那么为什么需要隔离？

其实最根本的目的是为了上文环境的物理隔离，当然可以设置不同的角色，权限，也是好处之一。

**主agent（架构师）：** 保持极其干净，清醒的头脑，主要负责主要目标，当遇到要阅读几百个文件等脏活时，派出一个子智能体。

**子Agent：（探路者）**拥有一个全新的，纯净的contextHistory,它可以疯狂的试错，反正也不会污染主agent的大脑。

![image](https://ali-bj2-oss-get-notes-prod.oss-accelerate.aliyuncs.com/get_notes_prod%2F202608121505%2Fgetnotes_img_1a9f06d240122e68irHxWas5.png?Expires=1795158345&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=yrmVd%2Bbm8%2FkE4jBjVh8BkTsX%2BXs%3D "image")

**** 为了拉起一个新的AgentEngine， 这个工具在初始化时，必然拿到大模型的Provider和当前工作区的信息。

更关键的是，防止子智能体乱搞破坏，我们通常只会给read权限。



**1.黑板架构与共享任务列表**

在前沿的team模式中，主agent不会死等，系统会分配一个全局共享任务列表。主agent把大拆解后的子任务写入任务列表，多个具备不同专长的子智能体像“消息订阅者”一样，各自认领任务并并行工作，他们的工作进度会实时更新在任务列表上，主agent可以随时查询并下发新的指令。



**2.点对点协商与依赖挂起**

前端子智能体发现缺少API接口,可以直接向后端子智能体发请求，此时前端子智能体挂起，等后端子智能体加完接口，才会被重新唤起，这种模式要求引擎底部有极强的协程调度器。



**3.群体辩论与一致性投票**

在一些某些敏感场景，或者调研需求，harness会同时拉起几个不同的大模型，然后相互审查对方的意见，直到达成多数票的共识，才会将最终报告反馈给人类，极大的消除了单一模型的幻觉。



### 可观测与科学度量



&nbsp;

&nbsp;

Agent链路追踪的本质是树（Tree），一个完整的Agent运行周期，天然具备一颗极度工整的树状结构：

Root Span（根跨度）：代表一次完整的 Run 任务。Child Spans（子跨度）：代表 ReAct 循环中的每一个 Turn。Leaf Spans（叶子节点）：代表每一个 Turn 内部的细分操作，例如 Generate（LLM 调用）、Execute（工具执行）、Compaction（内存压缩）。

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607212201%2Fgetnotes_img_1a97def2c0128fb0QbiremxE.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=vixkYvKEWLfdEMWNqgPUUR2jpO0%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

在真正成熟的Agent治理体系中，往往需要将**运行时链路追踪**与**因果、认知层追踪**结合起来，才能实现真正意义上的全链路可追踪。



当我们调整了阈值，添加了记忆，如何向老板证明agent是否真的变聪明了呢？在传统web中，我们有各种性能指标，延迟，单元测试等各种指标，但是在充满概率和黑盒的AI Agent开发中，不能只靠直觉，否则永远无法走向工业级应用。

**顶级驾驭工程会主动建立： 可被科学量化的自动评估体系（Benchmark & Evaluation）**

目前业界最权威的Coding Agent AI System 评测集是 SWE-bench，它源自普林斯顿大学的研究，通过爬取 12 个流行开源 Python 仓库的 Issue 与 Pull Request，构建了 2294 个真实软件工程任务（截止至发文时）。其评估核心逻辑可以凝练为四个字：**基于测试（Test-Driven Evaluation）。**



每个任务实例中，在未应用 Pull Request 变更的状态下，一组测试用例会失败；而在 Pull Request 合入后，同一组测试用例会通过。这些由失败转为通过（Fail-to-Pass）的测试，就是评估的核心信号。Agent 提交的不是一段描述，而是一个可以被直接应用的 git patch（代码差异文件），评估全程在隔离的 Docker 容器环境中执行，以确保结果可精确复现。一个 patch 被接受，当且仅当所有由失败转为通过的测试都翻转成功，且没有引入任何新的测试失败（即不产生回归）。



在驾驭工程中，我们可以借鉴SWE-bench的核心评估范式，已bug修复为例：

- **准备靶机（Testbed**）：提供一个有明确 Bug 的代码库。
- **设定指令（Prompt）**：告诉 Agent 有什么现象（比如运行 main.go 时抛出了空指针异常），让 Agent 自己去改。
- **客观断言（Assertion）**：Agent 说自己改好了不算数。我们通过执行一段验证脚本（比如 go test），来判断 Agent 是否真的让原本失败的测试变为通过，且没有破坏其他测试——这正是 SWE-bench Fail-to-Pass 范式的精髓。
- **计算综合得分**：结合我们在第 18、19 讲收集到的成本（Cost）、耗时（Duration）和轮数（Turns），给这次任务打一个综合分数。

![image](https://get-notes.umiwi.com/get_notes_prod%2F202607212214%2Fgetnotes_img_1a97dfb8800292e8bDWuFbJw.png?Expires=1789033211&OSSAccessKeyId=LTAI5t7toTp72R3TvdXf9QdK&Signature=5rKtOw1lUlKTTVAJjR6u%2FcE7WDY%3D&x-oss-process=image%2Fresize%2Cm_lfit%2Cw_720%2Ch_3240 "image")

SWE-bench 奠定了 Coding Agent 评估的基石，但“如何评估 AI Agent”这个问题，在更广泛的场景下，业界正在形成一套更体系化的方法论。

**1.结果评估 VS 轨迹评估**

结果评估只看最终答案对不对，类似于“考试只看最终分数”。SWE-bench 的 pass/fail 就是典型的结果评估，简单客观，易于自动化。

轨迹评估则关注 Agent 走过的每一步是否合理。它会比对 Agent 实际执行的工具调用序列与标准答案中期望的序列是否一致。轨迹层面的指标能够暴露推理过程中的失败，而结果层面的指标只能验证任务是否完成。举个例子：两个 Agent 都修好了 Bug，但一个走了 3 步、另一个走了 20 步，仅看结果你无从区分优劣，只有轨迹评估才能发现这种效率差距。



**2.LLM-as-Judge 与 Agent-as-Judge**

对于没有标准答案的开放性任务，测试脚本无法判断对错，于是出现了**用LLM来评判LLM的范式。**

Agent-as-Judge 框架则将这一思路延伸到了自主 Agent 领域。它提出用一个“裁判 Agent”来评估另一个“选手 Agent”，从而实现对完整轨迹的评估，而不仅仅是最终结果。在实践中，“多 Agent 裁判”范式会让多个具备不同视角的 LLM Agent 同时担任评委，模拟多维度的人类判断，以提升评估结论的可靠性。



**3.子目标完成率**

复杂任务往往不是一个简单的pass/fail可以衡量的，业界越来越多的采用分解子目标的方式：将一个大任务拆分为若干可独立验证的子步骤，分别打分，再加权求和。这种方式既能给出整体得分，也能精确定位agent在哪个环节掉链子。



4**.持续评估与防过拟合**

一个容易被忽视的问题是：当所有人都在同一个静态 Benchmark 上“卷”时，模型很容易通过记忆测试集来“虚假刷分”，而非真正具备解题能力。SWE-bench-Live 应运而生，它是一个可持续更新的动态评测集，任务全部来源于 2024 年以后产生的真实 GitHub Issue，以此规避数据污染和过拟合风险。这种“动态 Benchmark”的思路，持续引入新数据、让模型无法背答案，正在成为业界共识。



**5.与 CI/CD 流水线集成**

将评估嵌入 CI/CD 流水线，已经成为让 Agent 真正走向生产可信的基础设施。每一次 Prompt 模板变更、工具函数修改或模型版本升级，都自动触发一次 Benchmark 跑分，并对比历史基线，才能真正做到"每次改动心中有数"



&nbsp;

&nbsp;