import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import { getUserSetting } from '../../../../utils/frontend_helpers'

dayjs.extend(utc)

// Report controls choose calendar days. Include the last millisecond of the
// selected UTC day for the existing inclusive Date-based query contract.
export default function getCustomReportDates() {
  const today = dayjs.utc()
  const start = getUserSetting('customStartDate')
  const end = getUserSetting('customEndDate')
  return {
    startDate: start ? dayjs.utc(start).startOf('day').toDate() : today.startOf('month').toDate(),
    endDate: end ? dayjs.utc(end).endOf('day').toDate() : today.endOf('day').toDate(),
  }
}
