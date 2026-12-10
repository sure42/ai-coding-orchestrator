"use client";

import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { useMemo, useState } from "react";

type GNode = {
  id: string;
  type: string;
  title: string;
  body?: string;
  status?: string;
  severity?: string;
  stage?: number;
  evidence?: unknown[];
};

type GEdge = {
  id: string;
  from: string;
  to: string;
  type: string;
};

const KIND_LABEL: Record<string, string> = {
  requirement: "需求",
  stage: "阶段",
  artifact: "产物",
  checkpoint: "卡点",
  agent_run: "运行",
  ac: "AC",
  intent: "intent",
  fact: "事实",
  finding: "缺陷",
  hint: "提示",
  decision: "决策",
  parse_error: "解析错误",
};

const EDGE_TONE: Record<string, string> = {
  CONTAINS: "#9aa8a3",
  PRODUCES: "#6f847d",
  APPROVES: "#1f8a70",
  BLOCKS: "#b23a48",
  DERIVED_FROM: "#c9912b",
  RUNS: "#6b7c8f",
  addresses: "#4f6d8c",
  fixes: "#b23a48",
  supersedes: "#8b7c6b",
  produced_by: "#8b7c6b",
  derived_from: "#c9912b",
};

const nodeTypes = { devflow: DevflowNode };

function DevflowNode({ data }: NodeProps) {
  const d = data as {
    kind: string;
    label: string;
    status?: string;
    severity?: string;
    stage?: number;
  };
  return (
    <div className={`rf-node rf-kind-${d.kind}`} data-status={d.status ?? ""}>
      <Handle type="target" position={Position.Left} className="rf-handle" />
      <div className="rf-node-head">
        <span className="rf-kind">{KIND_LABEL[d.kind] ?? d.kind}</span>
        {d.stage != null ? <span className="rf-stage">{d.stage}</span> : null}
      </div>
      <p className="rf-node-title">{d.label}</p>
      <div className="rf-node-foot">
        {d.severity ? (
          <span className={`rf-sev sev-${severityTone(d.severity)}`}>
            {d.severity}
          </span>
        ) : null}
        {d.status ? <span className="rf-status">{d.status}</span> : null}
      </div>
      <Handle type="source" position={Position.Right} className="rf-handle" />
    </div>
  );
}

export function GraphView({
  nodes: rawNodes,
  edges: rawEdges,
  onSelectNode,
}: {
  nodes: GNode[];
  edges: GEdge[];
  onSelectNode: (id: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const visibleNodes = useMemo(
    () =>
      showAll
        ? rawNodes
        : rawNodes.filter((n) => !["agent_run", "intent"].includes(n.type)),
    [rawNodes, showAll],
  );
  const visibleEdges = useMemo(() => {
    const ids = new Set(visibleNodes.map((n) => n.id));
    return rawEdges.filter((e) => ids.has(e.from) && ids.has(e.to));
  }, [rawEdges, visibleNodes]);
  const { nodes, edges } = useMemo(
    () => layout(visibleNodes, visibleEdges),
    [visibleNodes, visibleEdges],
  );

  return (
    <div className="graph-canvas">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodeClick={(_e, node) => onSelectNode(node.id)}
        nodesConnectable={false}
        fitView
        fitViewOptions={{ padding: 0.08, maxZoom: 0.72 }}
        minZoom={0.15}
        maxZoom={1.4}
        proOptions={{ hideAttribution: false }}
      >
        <Background color="#d7dedb" gap={22} size={1} />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          style={{ width: 140, height: 96 }}
          nodeColor={(n) => {
            const status = (n.data as any)?.status;
            return status === "approved"
              ? "#1f8a70"
              : status === "awaiting_checkpoint"
                ? "#c9912b"
                : status === "blocked"
                  ? "#b23a48"
                  : "#9aa8a3";
          }}
          maskColor="rgba(244,246,245,0.78)"
        />
      </ReactFlow>
      <div className="graph-toolbar">
        <label>
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => setShowAll(e.target.checked)}
          />
          显示运行与 intent 节点
        </label>
        <span>
          {visibleNodes.length}/{rawNodes.length} 节点
        </span>
      </div>
      <div className="graph-legend" aria-hidden="true">
        <span><i style={{ background: "#1f8a70" }} />通过</span>
        <span><i style={{ background: "#c9912b" }} />待办</span>
        <span><i style={{ background: "#b23a48" }} />阻塞</span>
        <span><i style={{ background: "#9aa8a3" }} />其余</span>
      </div>
    </div>
  );
}

function layout(rawNodes: GNode[], rawEdges: GEdge[]) {
  const stageY = (stage = 0) => 90 + stage * 170;
  const artifactSeen = new Map<number, number>();
  const checkpointSeen = new Map<number, number>();
  const runSeen = new Map<number, number>();
  let extraIndex = 0;

  const nodes: Node[] = rawNodes.map((n) => {
    let x = 0;
    let y = 0;
    const stage = n.stage ?? 0;
    if (n.type === "requirement") {
      x = 0;
      y = stageY(stage) + 30;
    } else if (n.type === "stage") {
      x = 250;
      y = stageY(n.stage ?? 0);
    } else if (n.type === "artifact") {
      const i = artifactSeen.get(stage) ?? 0;
      artifactSeen.set(stage, i + 1);
      x = 520 + (i % 2) * 225;
      y = stageY(stage) + Math.floor(i / 2) * 82;
    } else if (n.type === "checkpoint") {
      const i = checkpointSeen.get(stage) ?? 0;
      checkpointSeen.set(stage, i + 1);
      x = 1000 + (i % 2) * 225;
      y = stageY(stage) + Math.floor(i / 2) * 82;
    } else if (n.type === "agent_run") {
      const i = runSeen.get(stage) ?? 0;
      runSeen.set(stage, i + 1);
      x = 1480 + (i % 2) * 225;
      y = stageY(stage) + Math.floor(i / 2) * 82;
    } else {
      x = 1960 + (extraIndex % 2) * 235;
      y = 90 + Math.floor(extraIndex / 2) * 88;
      extraIndex++;
    }
    return {
      id: n.id,
      type: "devflow",
      position: { x, y },
      data: {
        kind: n.type,
        label: n.title,
        status: n.status,
        severity: n.severity,
        stage: n.stage,
      },
    };
  });

  const edges: Edge[] = rawEdges.map((e) => {
    const color = EDGE_TONE[e.type] ?? "#9aa8a3";
    return {
      id: e.id,
      source: e.from,
      target: e.to,
      type: e.type === "addresses" || e.type === "derived_from" ? "default" : "smoothstep",
      animated: e.type === "BLOCKS",
      style: {
        stroke: color,
        strokeWidth: e.type === "CONTAINS" ? 1 : 1.4,
        strokeDasharray:
          e.type === "DERIVED_FROM" || e.type === "derived_from" || e.type === "supersedes"
            ? "5 4"
            : undefined,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color,
        width: 14,
        height: 14,
      },
    };
  });

  return { nodes, edges };
}

function severityTone(sev: string): string {
  if (sev === "高") return "high";
  if (sev === "中") return "mid";
  return "low";
}
