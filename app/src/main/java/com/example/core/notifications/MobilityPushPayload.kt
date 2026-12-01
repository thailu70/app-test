package com.example.core.notifications

import android.content.Intent
import com.example.core.environment.AppEnvironment

/** Push carries references only. Private details are loaded through the existing authenticated APIs. */
data class MobilityPushPayload(val requestId: String, val eventType: String, val scope: String, val kind: String) {
    companion object {
        const val EXTRA_ID = "passo_push_request_id"
        const val EXTRA_EVENT = "passo_push_event_type"
        const val EXTRA_SCOPE = "passo_push_scope"
        const val EXTRA_KIND = "passo_push_kind"
        private val keys = setOf("requestId", "eventType", "scope", "kind")
        private val events = setOf("NEW_REQUEST", "SELECTED", "QUOTES", "STATUS_ASSIGNED", "STATUS_AT_PICKUP", "STATUS_LOADED",
            "STATUS_IN_TRANSIT", "STATUS_AT_DESTINATION", "STATUS_AWAITING_CONFIRMATION", "STATUS_COMPLETED", "STATUS_DISPUTED", "STATUS_CANCELLED",
            "STATUS_ACCEPTED", "STATUS_IN_PROGRESS", "STATUS_OPEN", "STATUS_BOARDING", "STATUS_CONFIRMED", "STATUS_BOARDED", "BOOKING_UPDATED")
        fun parse(data: Map<String, String>): MobilityPushPayload? {
            if (data.keys != keys) return null
            val id = data["requestId"] ?: return null
            if (!Regex("[A-Za-z0-9][A-Za-z0-9_-]{0,149}").matches(id)) return null
            val event = data["eventType"]?.takeIf { it in events } ?: return null
            val scope = data["scope"]?.takeIf { it in setOf("DRIVER", "REQUEST", "PASSENGER") } ?: return null
            val kind = data["kind"]?.takeIf { it in setOf("CARGO", "GROUP", "TAXI", "SHARED") } ?: return null
            if ((kind in setOf("TAXI", "SHARED") && scope == "REQUEST") || (kind in setOf("CARGO", "GROUP") && scope == "PASSENGER")) return null
            return MobilityPushPayload(id, event, scope, kind)
        }
        fun fromIntent(intent: Intent): MobilityPushPayload? {
            if (intent.data != null) return null
            return parse(mapOf("requestId" to intent.getStringExtra(EXTRA_ID).orEmpty(),
                "eventType" to intent.getStringExtra(EXTRA_EVENT).orEmpty(), "scope" to intent.getStringExtra(EXTRA_SCOPE).orEmpty(),
                "kind" to intent.getStringExtra(EXTRA_KIND).orEmpty()))
        }
    }
}

internal fun mobilityPushAllowed(environment: AppEnvironment, notificationsGranted: Boolean, firebaseConfigured: Boolean): Boolean =
    environment == AppEnvironment.PRODUCTION && notificationsGranted && firebaseConfigured

/** Guest cargo/group requesters use REQUEST scope, but should still get their saved passenger alert tone. */
internal fun MobilityPushPayload.requiresAlertTone(): Boolean = when {
    scope == "DRIVER" && eventType == "NEW_REQUEST" -> true
    scope == "PASSENGER" && (
        kind == "SHARED" && eventType in setOf("NEW_REQUEST", "STATUS_OPEN") ||
            kind in setOf("TAXI", "SHARED") && eventType == "STATUS_ACCEPTED" ||
            kind in setOf("CARGO", "GROUP") && eventType == "QUOTES"
        ) -> true
    scope == "REQUEST" && kind in setOf("CARGO", "GROUP") && eventType in setOf(
        "QUOTES", "SELECTED", "STATUS_ASSIGNED", "STATUS_ACCEPTED"
    ) -> true
    else -> false
}

internal fun MobilityPushPayload.notificationCopy(): Pair<String, String> = when {
    eventType == "NEW_REQUEST" && scope == "PASSENGER" && kind == "SHARED" -> "Group ride nearby" to "A nearby group taxi has seats available. Open Passo to view it."
    eventType == "NEW_REQUEST" && scope == "DRIVER" && kind == "TAXI" -> "Taxi call nearby" to "A passenger is looking for a ride nearby. Open Passo to respond."
    eventType == "NEW_REQUEST" && scope == "DRIVER" && kind == "SHARED" -> "Group ride request nearby" to "A passenger requested a group ride near your location. Open Passo to respond."
    eventType == "NEW_REQUEST" && scope == "PASSENGER" && kind == "TAXI" -> "Taxi trip update" to "Open Passo to view your taxi request."
    eventType == "STATUS_OPEN" && scope == "PASSENGER" && kind == "SHARED" -> "Your group ride is ready" to "A nearby driver accepted your route. Open Passo to review the ride."
    eventType in setOf("BOOKING_UPDATED", "STATUS_BOARDED") -> "Shared ride booking updated" to "A shared ride booking has changed. Open Passo to view the latest boarding details."
    eventType == "NEW_REQUEST" -> "New transport request" to "A transport request is available near your last known location. Open Passo to review it and refresh your location."
    eventType == "QUOTES" -> "Driver offers received" to "Drivers have quoted for your request. Open Passo to compare offers."
    eventType in setOf("SELECTED", "STATUS_ASSIGNED", "STATUS_ACCEPTED", "STATUS_CONFIRMED") -> "Transport booking updated" to "Your transport booking has an update. Open Passo for the details."
    eventType == "STATUS_AT_PICKUP" -> "Your driver has arrived" to "Your driver is at the pickup point. Open Passo for details."
    eventType in setOf("STATUS_LOADED", "STATUS_IN_TRANSIT", "STATUS_IN_PROGRESS") -> "Your journey has started" to "Your transport is underway. Open Passo to follow the request."
    eventType in setOf("STATUS_AT_DESTINATION", "STATUS_AWAITING_CONFIRMATION") -> "Delivery or journey arrived" to "Your driver has arrived. Open Passo to check and confirm completion."
    eventType == "STATUS_COMPLETED" -> "Transport service completed" to "Your service is complete. Open Passo to view details or leave a review."
    else -> "Passo request updated" to "Your transport request has an update. Open Passo to view it."
}
