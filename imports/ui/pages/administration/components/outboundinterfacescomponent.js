import './outboundinterfacescomponent.html'
import OutboundInterfaces from '../../../../api/outboundinterfaces/outboundinterfaces'
import { showToast, showErrorToast } from '../../../../utils/frontend_helpers'
import { t } from '../../../../utils/i18n.js'

function resetOutboundInterfaceForm(templateInstance) {
    templateInstance.$('form').get(0).reset()
    templateInstance.$('.js-update-outbound-interface').addClass('d-none')
    templateInstance.$('.js-create-outbound-interface').removeClass('d-none')
}

Template.outboundinterfacescomponent.onCreated(function outboundinterfacesCreated() {
    this.subscribe('outboundinterfaces')
})
Template.outboundinterfacescomponent.helpers({
    outboundInterfaces() {
        return OutboundInterfaces.find()
    },
})
Template.outboundinterfacescomponent.events({
    'click .js-create-outbound-interface'(event, templateInstance) {
        event.preventDefault()
        Meteor.call('outboundinterfaces.insert',
            {
                name: templateInstance.$('#name').val(),
                description: templateInstance.$('#description').val(),
                processData: templateInstance.$('#processData').val(),
                active: templateInstance.$('#isActive').prop('checked'),
                faIcon: templateInstance.$('#faIcon').val(),
            }, (error) => {
                if (error) {
                    showErrorToast(error.reason || error.message)
                    console.error(error)
                } else {
                    resetOutboundInterfaceForm(templateInstance)
            }
        })
    },
    'click .js-update-outbound-interface'(event, templateInstance) {
        event.preventDefault()
        Meteor.call('outboundinterfaces.update',
            {
                _id: templateInstance.$('#_id').val(),
                name: templateInstance.$('#name').val(),
                description: templateInstance.$('#description').val(),
                processData: templateInstance.$('#processData').val(),
                active: templateInstance.$('#isActive').prop('checked'),
                faIcon: templateInstance.$('#faIcon').val(),
            }, (error) => {
                if (error) {
                    showErrorToast(error.error === 'notifications.interface_not_found' ? t(error.error) : error.reason || error.message)
                    console.error(error)
                } else {
                    showToast(t('notifications.success'))
                    resetOutboundInterfaceForm(templateInstance)
            }
        })
    },
    'click .js-edit-outbound-interface'(event, templateInstance) {
        const inboundInterface = OutboundInterfaces.findOne({ _id: templateInstance.$(event.currentTarget).data('interface-id') })
        templateInstance.$('#_id').val(inboundInterface._id)
        templateInstance.$('#faIcon').val(inboundInterface.faIcon)
        templateInstance.$('#name').val(inboundInterface.name)
        templateInstance.$('#description').val(inboundInterface.description)
        templateInstance.$('#processData').val(inboundInterface.processData)
        templateInstance.$('#isActive').prop('checked', inboundInterface.active)
        templateInstance.$('.js-update-outbound-interface').removeClass('d-none')
        templateInstance.$('.js-create-outbound-interface').addClass('d-none')
    },
    'click button[type=reset]'(event, templateInstance) {
        event.preventDefault()
        resetOutboundInterfaceForm(templateInstance)
    },
    'click .js-delete-outbound-interface'(event, templateInstance) {
        event.preventDefault()
        const _id = templateInstance.$(event.currentTarget).data('interface-id')
        Meteor.call('outboundinterfaces.remove', { _id }, (error) => {
            if (error) {
                showErrorToast(error.reason || error.message)
                console.error(error)
            } else {
                showToast(t('notifications.success'))
            }
        })
    },
})
