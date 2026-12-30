import './datatable.html'
import { t } from '../../utils/i18n.js'

Template.datatable.onRendered(() => {
  const templateInstance = Template.instance()
  templateInstance.autorun(() => {
    const columns = templateInstance.data.columns?.get()
    const data = templateInstance.data.data?.get()
    if (columns && data) {
      if (!templateInstance.datatableInstance) {
        import('frappe-datatable/dist/frappe-datatable.css').then(() => {
          import('frappe-datatable').then((datatable) => {
            const DataTable = datatable.default
            const datatableConfig = {
              columns,
              data,
              serialNoColumn: false,
              clusterize: false,
              layout: 'ratio',
              noDataMessage: t('tabular.sZeroRecords'),
            }
            try {
              window.requestAnimationFrame(() => {
                if (templateInstance.view.isDestroyed || templateInstance.datatableInstance) return
                const container = templateInstance.find('.js-datatable-container')
                if (!container?.isConnected) return
                const latestColumns = templateInstance.data.columns?.get()
                const latestData = templateInstance.data.data?.get()
                if (!latestColumns || !latestData) return
                templateInstance.datatableInstance = new DataTable(container, {
                  ...datatableConfig,
                  columns: latestColumns,
                  data: latestData,
                })
                templateInstance.$('.dt-scrollable').height('+=4')
              })
            } catch (datatableCreationError) {
              console.error(`Caught error: ${datatableCreationError}`)
            }
          })
        })
      } else {
        try {
          templateInstance.datatableInstance.refresh(data, columns)
        } catch (datatableRefreshError) {
          console.error(`Caught error: ${datatableRefreshError}`)
        }
      }
    }
  })
})
