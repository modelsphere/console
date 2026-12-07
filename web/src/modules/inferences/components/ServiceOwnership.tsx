import { Badge } from "@modelsphere/ui";
import type { ServiceOwner } from "@swiss/lib/api";
import { useT } from "@/modules/inferences/i18n";
import { serviceRelationship, type ServiceRelationship } from "../service-relationship";

export interface ServiceOwnerProps {
  owner: ServiceOwner;
  compact?: boolean;
  assigned?: boolean;
}

export function ServiceOwnership({ owner, compact, assigned }: ServiceOwnerProps) {
  const t = useT();
  return (
    <div className={compact ? "mt-1 text-xs" : "rounded-md border p-3 text-sm"}>
      <Badge variant="outline">{t(assigned ? "serviceOwner.assigned" : "serviceOwner.managed")}</Badge>{" "}
      <span>
        {owner.kind} {owner.namespace}/{owner.name}
      </span>
      {!compact && <p className="mt-2">{t(owner.verified ? "serviceOwner.description" : "serviceOwner.anomaly")}</p>}
    </div>
  );
}

export function ServiceRelationshipBadge({ service, compact }: { service: ServiceRelationship; compact?: boolean }) {
  const t = useT();
  const { state } = serviceRelationship(service);
  const owner = state === "owned" ? service.managedBy : state === "referenced" ? service.assignedTo : undefined;
  if (state === "standalone") return null;
  return (
    <div className="space-y-1">
      {(!compact || !owner) && <Badge variant="outline">{t(`serviceRelationship.${state}`)}</Badge>}
      {owner && <ServiceOwnership owner={owner} compact={compact} assigned={state === "referenced"} />}
    </div>
  );
}
