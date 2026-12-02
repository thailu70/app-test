package com.example.ui.screens.auth

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.core.localization.AppLanguage
import com.example.data.api.*
import com.example.data.entity.commuterServiceClass
import com.example.ui.screens.passenger.*
import com.example.ui.screens.taxi.TaxiPendingNavigation
import com.example.ui.viewmodel.AppRole
import com.example.ui.viewmodel.MainViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Account secrets intentionally live only in memory, never SavedState or preferences. */
internal class AuthDraft(routeId: String?, routeName: String?, tier: String?) {
    val isCustomCommute = routeName == "Requested commuter route" && routeId.isNullOrBlank()
    var name by mutableStateOf("")
    var phone by mutableStateOf("")
    var password by mutableStateOf("")
    var confirmation by mutableStateOf("")
    var adultConfirmed by mutableStateOf(false)
    var selectedRoute by mutableStateOf(routeId.orEmpty())
    var selectedRouteName by mutableStateOf(routeName.orEmpty())
    var tier by mutableStateOf(tier ?: "Economy")
    var license by mutableStateOf("")
    var service by mutableStateOf("Daily Commuter")
    var plate by mutableStateOf("")
    var vehicleModel by mutableStateOf("")
    var vehicleColor by mutableStateOf("")
    var emergencyContactName by mutableStateOf("")
    var emergencyContactPhone by mutableStateOf("")
    var vehicleType by mutableStateOf("MINIBUS_14")
    var company by mutableStateOf("")
    var routeMode by mutableStateOf("custom")
    var pickup by mutableStateOf("")
    var destination by mutableStateOf("")
    var pickupPoint by mutableStateOf<Pair<Double, Double>?>(null)
    var destinationPoint by mutableStateOf<Pair<Double, Double>?>(null)
    var departure by mutableStateOf("06:30")
    var journey by mutableStateOf("Two way")
    var monthlyFee by mutableStateOf("")
    var quote by mutableStateOf<DriverQuoteResponse?>(null)
    var quotedKey by mutableStateOf<String?>(null)
    var quoteLoading by mutableStateOf(false)
    var quoteError by mutableStateOf<String?>(null)
    var quoteRefresh by mutableIntStateOf(0)
}

internal fun authText(language: AppLanguage, en: String, am: String, om: String): String = when (language) {
    AppLanguage.ENGLISH -> en
    AppLanguage.AMHARIC -> am
    AppLanguage.OROMO -> om
}

@Composable
internal fun NativeAuthFlow(
    model: MainViewModel, role: AppRole, initialRegister: Boolean, routeId: String?, routeName: String?,
    tier: String?, onExit: () -> Unit, modifier: Modifier = Modifier, taxiPassenger: Boolean = false,
    driverApplicationListState: LazyListState? = null
) {
    val language by model.currentLanguage.collectAsState()
    val routes by model.allRoutes.collectAsState()
    val authError by model.authError.collectAsState()
    val authBusy by model.authBusy.collectAsState()
    val registrationMessage by model.registrationMessage.collectAsState()
    val driver = role == AppRole.DRIVER
    val applicationState by model.driverApplications.state.collectAsState()
    val scope = rememberCoroutineScope()
    val draft = remember(role, routeId, routeName, tier) { AuthDraft(routeId, routeName, tier) }
    var register by remember(role, initialRegister) { mutableStateOf(initialRegister) }
    var step by remember(role) { mutableIntStateOf(0) }
    val busy = authBusy || (driver && applicationState.busy)
    var waitingForAuth by remember { mutableStateOf(false) }
    var loginOtpSent by remember(role) { mutableStateOf(false) }
    var loginOtpCode by remember(role) { mutableStateOf("") }
    var registrationOtpSent by remember(role) { mutableStateOf(false) }
    var registrationOtpCode by remember(role) { mutableStateOf("") }
    var registrationOtpToken by remember(role) { mutableStateOf<String?>(null) }
    var otpSending by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var help by remember { mutableStateOf(false) }
    var companies by remember { mutableStateOf<List<TransportCompanyDto>>(emptyList()) }
    var companyError by remember { mutableStateOf<String?>(null) }
    var vehicleTypes by remember { mutableStateOf<List<VehicleTypeOption>>(emptyList()) }
    var vehicleTypesLoading by remember { mutableStateOf(false) }
    var vehicleTypesError by remember { mutableStateOf<String?>(null) }
    val taxiPendingLogin = remember(taxiPassenger) { if (taxiPassenger) TaxiPendingNavigation.peek()?.takeIf { it.loginOtpSent } else null }
    LaunchedEffect(taxiPendingLogin) {
        taxiPendingLogin?.let { pending ->
            draft.phone = pending.phone.orEmpty()
            loginOtpSent = true
            loginOtpCode = ""
        }
    }
    fun t(en: String, am: String, om: String) = authText(language, en, am, om)
    fun switchMode(value: Boolean) {
        register = value; step = 0; message = null; waitingForAuth = false
        loginOtpSent = false; loginOtpCode = ""; otpSending = false
        registrationOtpSent = false; registrationOtpCode = ""; registrationOtpToken = null
        draft.phone = ""; draft.password = ""; draft.confirmation = ""; draft.adultConfirmed = false
        if (value) draft.name = ""
        model.clearRegistrationMessage()
    }
    fun back() {
        message = null; waitingForAuth = false
        if (register && step > 0) step-- else onExit()
    }
    BackHandler { back() }
    LaunchedEffect(registrationMessage) {
        if (driver && !registrationMessage.isNullOrBlank()) {
            register = false; step = 0; draft.password = ""; draft.confirmation = ""
        }
    }
    LaunchedEffect(routes) {
        if (draft.selectedRoute.isBlank() && routeName != "Requested commuter route") {
            routes.firstOrNull { it.active }?.let { draft.selectedRoute = it.id; draft.selectedRouteName = it.name }
        }
    }
    LaunchedEffect(draft.service, step) {
        if (driver && register && step == 1 && draft.service == "Intercity") {
            companyError = null
            try {
                val response = ApiClient.getService().getTransportCompanies()
                if (response.isSuccessful && response.body()?.success == true) {
                    companies = response.body()?.companies.orEmpty()
                    if (companies.none { it.id == draft.company }) draft.company = ""
                    if (companies.isEmpty()) companyError = "No registered transport companies are available."
                } else companyError = "Could not load companies. Return and try again."
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { companyError = "Could not load companies. Check your connection and try again." }
        }
    }
    LaunchedEffect(driver, register, draft.service, step) {
        if (!driver || !register || step != 1 || draft.service == "Intercity") return@LaunchedEffect
        vehicleTypesLoading = true
        vehicleTypesError = null
        try {
            vehicleTypes = model.fetchRegistrationVehicleTypes()
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) {
            vehicleTypes = VehicleTypeOption.DEFAULTS
            vehicleTypesError = "Could not refresh vehicle types. Standard options are shown."
        } finally { vehicleTypesLoading = false }
        if (vehicleTypes.none { it.code == draft.vehicleType }) draft.vehicleType = vehicleTypes.firstOrNull()?.code.orEmpty()
    }
    fun identityProblem(): String? = when {
        draft.name.trim().isBlank() -> t("Enter your full name.", "ሙሉ ስምዎን ያስገቡ።", "Maqaa guutuu kee galchi.")
        canonicalAccountPhone(draft.phone) == null -> t("Enter a valid mobile number.", "ትክክለኛ ስልክ ያስገቡ።", "Lakkoofsa bilbilaa sirrii galchi.")
        driver && step > 0 && registrationOtpToken.isNullOrBlank() -> t("Verify your phone number before continuing.", "ከመቀጠልዎ በፊት ስልክዎን ያረጋግጡ።", "Itti fufuu kee dura bilbila kee mirkaneessi.")
        !driver && draft.password.length < 10 -> t("Use a password with at least 10 characters.", "ቢያንስ 10 ፊደላት ያሉት የይለፍ ቃል ይጠቀሙ።", "Jecha iccitii yoo xiqqaate qubee 10 qabu fayyadami.")
        !driver && draft.password.toByteArray(Charsets.UTF_8).size > 72 -> t("Use a password with no more than 72 bytes.", "ከ72 ባይት ያልበለጠ የይለፍ ቃል ይጠቀሙ።", "Jecha iccitii baayitii 72 gadi fayyadami.")
        !driver && draft.password != draft.confirmation -> t("The passwords do not match.", "የይለፍ ቃሎቹ አይመሳሰሉም።", "Jechoonni iccitii wal hin fakkaatan.")
        else -> null
    }
    fun continueRegistration() {
        val problem = identityProblem()
        if (problem != null) { message = problem; return }
        if (driver) {
            val phone = canonicalAccountPhone(draft.phone) ?: return
            if (!registrationOtpToken.isNullOrBlank()) { message = null; step = 1; return }
            if (!registrationOtpSent) {
                otpSending = true; message = null
                model.requestRegistrationOtp(phone) { sent, error ->
                    otpSending = false
                    if (sent != null) { registrationOtpSent = true; registrationOtpCode = ""; message = sent }
                    else message = error ?: t("Could not send the verification code. Try again.", "የማረጋገጫ ኮዱን መላክ አልተቻለም። እንደገና ይሞክሩ።", "Koodii mirkaneessaa erguun hin danda'amne. Irra deebi'i.")
                }
                return
            }
            if (!registrationOtpCode.matches(Regex("\\d{6}"))) { message = t("Enter the six-digit SMS code.", "ከኤስኤምኤስ የተላከውን ስድስት አሃዝ ኮድ ያስገቡ።", "Koodii SMS lakkoofsa ja'a galchi."); return }
            otpSending = true; message = null
            model.verifyRegistrationOtp(phone, registrationOtpCode) { token, error ->
                otpSending = false
                if (!token.isNullOrBlank()) { registrationOtpToken = token; message = null; step = 1 }
                else message = error ?: t("The code could not be verified. Request another code.", "ኮዱን ማረጋገጥ አልተቻለም። ሌላ ኮድ ይጠይቁ።", "Koodiin mirkaneessuun hin danda'amne. Koodii biraa gaafadhu.")
            }
            return
        }
        message = null; waitingForAuth = false; step = 1
    }
    fun submit() {
        val problem = identityProblem() ?: when {
            !draft.adultConfirmed -> t("Confirm that you are 18 or older to create an account.", "መለያ ለመፍጠር ዕድሜዎ 18 ወይም ከዚያ በላይ መሆኑን ያረጋግጡ።", "Herrega uumuuf umriin kee 18 yookaan isaa ol ta'uu mirkaneessi.")
            !driver && !taxiPassenger && draft.isCustomCommute && draft.pickup.isBlank() -> "Enter your pickup location."
            !driver && !taxiPassenger && draft.isCustomCommute && draft.destination.isBlank() -> "Enter your destination."
            !driver && !taxiPassenger && !draft.isCustomCommute && routes.none { it.id == draft.selectedRoute && it.active } -> "Choose an active daily route to create your account."
            driver && draft.license.isBlank() -> "Enter your commercial driving licence number."
            driver && draft.emergencyContactName.trim().length < 2 -> "Enter your emergency contact name."
            driver && canonicalAccountPhone(draft.emergencyContactPhone) == null -> "Enter a valid emergency contact phone number."
            driver && draft.vehicleColor.trim().length < 2 -> "Enter the vehicle color."
            driver && draft.service == "Intercity" && companies.none { it.id == draft.company } -> "Choose a registered transport company."
            driver && draft.service != "Intercity" && (draft.plate.isBlank() || draft.vehicleModel.isBlank()) -> "Enter your vehicle plate and model."
            driver && draft.service != "Intercity" && vehicleTypesLoading -> "Wait for vehicle types to finish loading."
            driver && draft.service != "Intercity" && vehicleTypes.none { it.code == draft.vehicleType } -> "Choose an available vehicle type."
            driver && draft.service !in setOf("Intercity", "Meter Taxi") && (draft.pickup.trim().length < 2 || draft.destination.trim().length < 2) -> "Enter your departure and destination."
            driver && draft.service == "Daily Commuter" && (draft.quoteLoading || draft.quotedKey != driverQuoteKey(draft)) -> "Check the monthly vehicle fee before submitting."
            driver && draft.service == "Daily Commuter" && driverMonthlyFee(draft) == null -> "Enter a valid monthly fee for the whole vehicle, up to ETB 1,000,000."
            else -> null
        }
        if (problem != null) { message = problem; return }
        waitingForAuth = true; message = null
        val intercity = driver && draft.service == "Intercity"
        if (driver) {
            scope.launch { model.driverApplications.register(DriverApplicationInput(
                fullName = draft.name.trim(), phone = draft.phone.trim(), password = "",
                licenseNumber = draft.license.trim(), serviceType = when (draft.service) {
                    "Meter Taxi" -> "TAXI"; "Intercity" -> "INTERCITY"; "Group Travel" -> "GROUP_TRAVEL"; "Cargo" -> "CARGO"; else -> "DAILY_COMMUTE"
                },
                companyId = draft.company.takeIf { intercity }, assignedVehiclePlate = draft.plate.trim().takeUnless { intercity },
                vehicleModel = draft.vehicleModel.trim().takeUnless { intercity }, vehicleType = draft.vehicleType.takeUnless { intercity },
                routeChoice = "PROPOSED".takeUnless { intercity || draft.service == "Meter Taxi" }, proposedDeparture = draft.pickup.trim().takeUnless { intercity || draft.service == "Meter Taxi" },
                proposedDestination = draft.destination.trim().takeUnless { intercity || draft.service == "Meter Taxi" }, proposedMonthlyFeeEtb = if (draft.service == "Daily Commuter") driverMonthlyFee(draft) else null,
                proposedMonthlyFeeBasis = "PER_VEHICLE".takeIf { draft.service == "Daily Commuter" },
                emergencyContactName = draft.emergencyContactName.trim(), emergencyContactPhone = draft.emergencyContactPhone.trim(),
                vehicleColor = draft.vehicleColor.trim(), verificationToken = registrationOtpToken
            )) }
            return
        }
        val proposed = driver && draft.routeMode == "custom"
        model.register(
            fullName = draft.name.trim(), phone = draft.phone.trim(), email = "", password = draft.password, role = role,
            licenseNumber = draft.license.trim(), companyName = if (intercity) draft.company else "",
            assignedVehiclePlate = if (intercity) "" else draft.plate.trim(), vehicleModel = if (intercity) "" else draft.vehicleModel.trim(),
            vehicleType = draft.vehicleType, appliedRouteId = if (taxiPassenger || intercity || proposed || (!driver && draft.isCustomCommute)) "" else draft.selectedRoute,
            appliedRouteName = when {
                taxiPassenger -> ""
                intercity -> "Driver service preference: City Travel | Transport company: " + draft.company + " | Tier: " + draft.tier
                proposed -> "Driver service preference: Daily Commuter | Proposed route | Pickup: ${draft.pickup} | Destination: ${draft.destination} | Departure: ${draft.departure} | Journey: ${draft.journey} | Tier: ${draft.tier}"
                driver -> "Driver service preference: Daily Commuter | Route: ${draft.selectedRouteName} | Tier: ${draft.tier}"
                draft.isCustomCommute -> "Requested commuter route | Pickup: ${draft.pickup} | Destination: ${draft.destination} | Journey: ${draft.journey} | Tier: ${draft.tier}"
                else -> draft.selectedRouteName
            },
            serviceClass = if (!driver && !taxiPassenger) commuterServiceClass(draft.tier) else null,
            serviceType = if (!driver && taxiPassenger) "TAXI" else null
        )
    }
    if (driver && applicationState.application != null) {
        LaunchedEffect(applicationState.application?.account?.id) { draft.password = ""; draft.confirmation = "" }
        DriverApplicationScreen(model.driverApplications, language, model::setLanguage,
            onBack = { model.driverApplications.close(); register = false; step = 0; onExit() },
            onSignIn = { model.driverApplications.close(); register = false; step = 0; draft.password = ""; message = null },
            modifier = modifier, providedListState = driverApplicationListState)
        return
    }
    if (help) {
        PasswordRecoveryScreen(model, role, language, draft.phone, onBack = { help = false; draft.password = "" }, modifier = modifier)
        return
    }

    BoxWithConstraints(modifier.fillMaxSize().background(CommuteCream).windowInsetsPadding(WindowInsets.safeDrawing).imePadding()) {
        val headerHeight = if (register) (maxHeight * .35f).coerceIn(200.dp, 310.dp) else (maxHeight * .40f).coerceIn(220.dp, 340.dp)
        LazyColumn(Modifier.fillMaxSize().testTag("auth_content"), contentPadding = PaddingValues(bottom = 12.dp)) {
            item {
                if (!register || step == 0) AuthPhotoHeader(driver, register, language, model::setLanguage, ::back, Modifier.height(headerHeight))
                else AuthCompactHeader(language, model::setLanguage, ::back)
            }
            item {
                Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp).testTag("auth_form_card"), verticalArrangement = Arrangement.spacedBy(if (register) 6.dp else 10.dp)) {
                    AuthRoleBadge(driver, language, if (register && !driver) Modifier.align(Alignment.CenterHorizontally) else Modifier)
                    if (!register || step == 0) AuthIdentityTitle(driver, register, language)
                    if (register) AuthStepProgress(step, driver, language)
                    if (!register || step == 0) {
                        if (register) AuthField(draft.name, { draft.name = it; message = null }, t("Full name", "ሙሉ ስም", "Maqaa guutuu"),
                            Modifier.fillMaxWidth().testTag("auth_full_name_input"), enabled = !busy, language = language)
                        AuthField(draft.phone, { value ->
                            if (driver && draft.phone != value) { registrationOtpSent = false; registrationOtpCode = ""; registrationOtpToken = null }
                            draft.phone = value; message = null
                        }, t("Mobile phone number", "የሞባይል ስልክ ቁጥር", "Lakkoofsa bilbilaa"),
                            Modifier.fillMaxWidth().testTag("auth_phone_input"), phone = true, enabled = !busy && !otpSending, language = language)
                        if (register && !driver) {
                            AuthField(draft.password, { draft.password = it; message = null }, t("Create password", "የይለፍ ቃል", "Jecha iccitii"),
                                Modifier.fillMaxWidth().testTag("auth_password_input"), password = true, enabled = !busy,
                                helper = t("Use at least 10 characters.", "ቢያንስ 10 ፊደላት ይጠቀሙ።", "Yoo xiqqaate qubee 10 fayyadami."), language = language)
                            AuthField(draft.confirmation, { draft.confirmation = it; message = null }, t("Confirm password", "የይለፍ ቃል ያረጋግጡ", "Jecha iccitii mirkaneessi"),
                                Modifier.fillMaxWidth().testTag("auth_confirm_password_input"), password = true, enabled = !busy, language = language)
                        } else if (register && driver && registrationOtpSent) {
                            AuthField(registrationOtpCode, { registrationOtpCode = it.filter(Char::isDigit).take(6); message = null },
                                t("SMS verification code", "የኤስኤምኤስ ማረጋገጫ ኮድ", "Koodii mirkaneessaa SMS"),
                                Modifier.fillMaxWidth().testTag("auth_driver_registration_otp"), phone = true, enabled = !busy && !otpSending, language = language)
                            TextButton(onClick = { registrationOtpSent = false; registrationOtpCode = ""; registrationOtpToken = null; message = null },
                                enabled = !busy && !otpSending, modifier = Modifier.align(Alignment.End).testTag("auth_driver_change_phone")) {
                                Text(t("Change number or code", "ቁጥር ወይም ኮድ ቀይር", "Lakkoofsa yookaan koodii jijjiiri"), color = CommuteTeal)
                            }
                        } else if (loginOtpSent) {
                            AuthField(loginOtpCode, { loginOtpCode = it.filter(Char::isDigit).take(6); message = null }, t("SMS sign-in code", "የኤስኤምኤስ መግቢያ ኮድ", "Koodii seensa SMS"),
                                Modifier.fillMaxWidth().testTag("auth_login_otp_input"), phone = true, enabled = !busy && !otpSending, language = language)
                            TextButton(onClick = { loginOtpSent = false; loginOtpCode = ""; message = null }, enabled = !busy && !otpSending,
                                modifier = Modifier.align(Alignment.End).testTag("auth_change_phone")) { Text(t("Change number", "ቁጥሩን ቀይር", "Lakkoofsa jijjiiri"), color = CommuteTeal) }
                        }
                    }
                    if (register && step == 1) {
                        AuthRegistrationDetails(draft, driver, routes.filter { it.active }, companies, companyError, language, !busy,
                            vehicleTypes, vehicleTypesLoading, vehicleTypesError, model.driverApplications, taxiPassenger = taxiPassenger)
                    }
                    (message ?: authError?.takeIf { waitingForAuth })?.let { Text(it, color = androidx.compose.ui.graphics.Color(0xFFAC2F2F), fontSize = 12.sp, modifier = Modifier.testTag("auth_error")) }
                    if (driver && waitingForAuth) applicationState.error?.let { Text(it, color = androidx.compose.ui.graphics.Color(0xFFAC2F2F), fontSize = 12.sp, modifier = Modifier.testTag("auth_application_error")) }
                    registrationMessage?.let { Text(it, color = CommuteTeal, fontSize = 13.sp, modifier = Modifier.testTag("auth_registration_message")) }
                    if (!register || step == 0) AuthPrimaryButton(
                        if (register && driver) if (registrationOtpSent) t("Verify & continue", "አረጋግጥ እና ቀጥል", "Mirkaneessi fi itti fufi") else t("Send verification code", "የማረጋገጫ ኮድ ላክ", "Koodii mirkaneessaa ergi")
                        else if (register) t("Continue", "ቀጥል", "Itti fufi") else if (loginOtpSent) t("Verify & sign in", "አረጋግጥ እና ግባ", "Mirkaneessi fi seeni") else t("Send sign-in code", "የመግቢያ ኮድ ላክ", "Koodii seensaa ergi"),
                        onClick = {
                            if (register) continueRegistration()
                            else if (canonicalAccountPhone(draft.phone) == null) message = t("Enter a valid mobile number.", "ትክክለኛ የሞባይል ቁጥር ያስገቡ።", "Lakkoofsa bilbilaa sirrii galchi.")
                            else if (!loginOtpSent) {
                                otpSending = true; message = null; waitingForAuth = false
                                val canonicalPhone = canonicalAccountPhone(draft.phone)!!
                                model.requestLoginOtp(canonicalPhone) { sent, error ->
                                    otpSending = false
                                    if (sent != null) { loginOtpSent = true; message = sent }
                                    else message = error ?: t("Unable to send a sign-in code. Please try again.", "የመግቢያ ኮድ መላክ አልተቻለም። እንደገና ይሞክሩ።", "Koodii seensaa erguun hin danda'amne. Irra deebi'i.")
                                }
                            } else if (!loginOtpCode.matches(Regex("\\d{6}"))) message = t("Enter the six-digit code.", "ስድስት አሃዝ ያለውን ኮድ ያስገቡ።", "Koodii lakkoofsa ja'a galchi.")
                            else {
                                val canonicalPhone = canonicalAccountPhone(draft.phone)!!
                                waitingForAuth = true; message = null; model.loginWithOtp(canonicalPhone, loginOtpCode, role)
                            }
                        }, modifier = Modifier.testTag("auth_submit_button"), enabled = !busy && !otpSending, busy = busy || otpSending)
                    if (register && step == 1) AuthPrimaryButton(
                        if (driver) t("Continue to documents", "ወደ ሰነዶች ቀጥል", "Gara sanadootaatti itti fufi") else t("Create account", "መለያ ፍጠር", "Herrega uumi"),
                        ::submit, Modifier.testTag(if (driver) "auth_driver_submit" else "auth_passenger_submit"), enabled = !busy && draft.adultConfirmed, busy = busy)
                    if (register && driver) Text(t("Verify your phone by SMS to continue. After submitting your details and files, an administrator reviews your application.", "ለመቀጠል ስልክዎን በኤስኤምኤስ ያረጋግጡ። ዝርዝሮችና ሰነዶች ከተላኩ በኋላ አስተዳዳሪ ይገመግማል።", "Itti fufuuf bilbila kee SMS'n mirkaneessi. Odeeffannoo fi sanadoota erga ergitee booda bulchaan iyyata kee ni gamaaggama."), fontSize = 11.sp, color = CommuteInk, modifier = Modifier.testTag("auth_verification_notice"))
                    else if (register) Text(t("Phone verification is optional for now. We’ll notify you when it’s time to verify.", "ለአሁኑ ስልክ ማረጋገጥ አማራጭ ነው። ማረጋገጥ ሲያስፈልግ እናሳውቅዎታለን።", "Ammaaf bilbila mirkaneessuun filannoo dha. Yeroo mirkaneessuu qabdu si beeksifna."), fontSize = 11.sp, color = CommuteInk, modifier = Modifier.testTag("auth_verification_notice"))
                    if (driver && register && step == 0) Text(t("Next: licence and service details. Approval required.", "ቀጣይ፦ ፈቃድ እና የአገልግሎት ዝርዝር። ፈቃድ ያስፈልጋል።", "Itti aansuun: eeyyamaa fi odeeffannoo tajaajilaa. Hayyamni barbaachisa."), color = CommuteInk, fontSize = 10.sp)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                        Text(if (register) t("Already registered?", "ተመዝግበዋል?", "Duraan galmoofteettaa?") else t("New to PASSO?", "ለPASSO አዲስ ነዎት?", "PASSO irratti haaraa?"), color = CommuteInk, fontSize = 12.sp)
                        TextButton(onClick = { switchMode(!register) }, enabled = !busy, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp), modifier = Modifier.height(if (register) 32.dp else 48.dp).testTag(if (register) "auth_signin_link" else "auth_signup_link")) {
                            Text(if (register) t("Sign in", "ግባ", "Seeni") else if (driver) t("Create driver account", "የሹፌር መለያ ፍጠር", "Herrega konkolaachisaa uumi") else t("Create an account", "መለያ ፍጠር", "Herrega uumi"), color = CommuteTeal, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                    if (!register && driver) Text(t("Sign in to follow your application. Driving and passenger allocation open after final approval.", "ማመልከቻዎን ለመከታተል ይግቡ። የሥራ መዳረሻ ከመጨረሻ ፈቃድ በኋላ ይከፈታል።", "Iyyata kee hordofuuf seeni. Hojii konkolaachisummaa hayyama dhumaa booda bana."), color = CommuteInk, fontSize = 11.sp)
                    if (!register && !driver) TextButton(onClick = onExit, modifier = Modifier.align(Alignment.CenterHorizontally).testTag("auth_browse_routes")) {
                        Icon(Icons.Default.DirectionsBus, null, tint = CommuteTeal); Spacer(Modifier.width(6.dp))
                        Text(t("Browse daily routes", "የዕለት መስመሮችን ያስሱ", "Karaalee guyyaa ilaali"), color = CommuteTeal, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

@Composable
private fun AuthCompactHeader(language: AppLanguage, onLanguage: (AppLanguage) -> Unit, onBack: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        IconButton(onClick = onBack, modifier = Modifier.testTag("auth_header_back")) { Icon(Icons.Default.ArrowBack, "Back", tint = CommuteInk) }
        Column(Modifier.weight(1f)) {
            Image(painterResource(R.drawable.auth_passo_wordmark), "PASSO", Modifier.width(105.dp).height(28.dp))
            Text("Go Further, Together.", color = CommuteInk, fontSize = 9.sp)
        }
        Box(Modifier.weight(1.3f)) { CommuterLanguageSwitch(language, onLanguage, compact = true) }
    }
}
