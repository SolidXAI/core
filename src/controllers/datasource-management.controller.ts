import { Controller, Get } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { DatasourceManagementService } from "../services/datasource-management.service";

@Controller("datasource-management")
@ApiTags("Solid Core")
export class DatasourceManagementController {
    constructor(
        private readonly datasourceManagementService: DatasourceManagementService,
    ) { }

    @ApiBearerAuth("jwt")
    @Get()
    findMany() {
        return this.datasourceManagementService.findMany();
    }
}
