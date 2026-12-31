import { ExternalApiPolicy } from '../../contracts';
import { op } from '../operation';

const scope = 'https://www.googleapis.com/auth/drive';
const read = [scope + '.readonly', scope, scope + '.metadata.readonly'];

export const drive: ExternalApiPolicy = {
    origin: 'https://www.googleapis.com',
    operations: [
        op('drive.files.list', 'GET', '/drive/v3/files', 'read', read, ['q', 'fields', 'pageSize', 'pageToken']),
        op('drive.files.get', 'GET', '/drive/v3/files/:id', 'read', read, ['fields']),
    ],
};
