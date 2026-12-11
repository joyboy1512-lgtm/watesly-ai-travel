import { Module } from "@nestjs/common";
import { AuditService } from "../common/audit.service";
import { PipelineModule } from "../pipeline/pipeline.module";
import { SupplierWorkspaceController } from "./supplier-workspace.controller";
import { SupplierWorkspaceService } from "./supplier-workspace.service";

@Module({
  imports: [PipelineModule],
  controllers: [SupplierWorkspaceController],
  providers: [SupplierWorkspaceService, AuditService],
})
export class SupplierWorkspaceModule {}
