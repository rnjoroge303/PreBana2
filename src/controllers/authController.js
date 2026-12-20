const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const { clearAuthCookie, issueAuthCookie, verifyRequestUser, verifyLegacyRequestUser } = require("../middleware/auth");
const {
    DEFAULT_STAFF_PERMISSIONS,
    parseStaffPermissions,
    validateStaffPermissions
} = require("../services/staffPermissions");
const { getDb } = require("../db/db");
const { recordStaffSignIn, recordStaffSignOut } = require("../middleware/activityLogger");
const bcryptRounds = 12;
let usersCollectionPromise;

function normalizeRole(value){
    const role = String(value || "").trim().toLowerCase();
    return ["admin", "staff", "client"].includes(role) ? role : null;
}

function normalizeEmail(value){
    return String(value || "").trim().toLowerCase();
}

function normalizePhone(value){
    const digits = String(value || "").replace(/\D/g, "");
    if (digits.startsWith("0") && digits.length >= 10){
        return `254${digits.slice(1)}`;
    }
    if (digits.startsWith("254")){
        return digits;
    }
    return digits;
}

function isValidEmail(email){
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getAdminBootstrapConfig(){
    const email = normalizeEmail(process.env.ADMIN_EMAIL);
    const password = String(process.env.ADMIN_PASSWORD || "");
    if (!email && !password){
        return null;
    }
    if (!isValidEmail(email) || Buffer.byteLength(password, "utf8") < 8 || Buffer.byteLength(password, "utf8") > 72){
        throw new Error("Configure ADMIN_EMAIL and an ADMIN_PASSWORD between 8 and 72 bytes to create the initial administrator.");
    }
    return { email, password };
}

async function getUsersCollection(){
    if (!usersCollectionPromise){
        usersCollectionPromise = (async () => {
            const db = await getDb();
            const collection = db.collection("users");
            await collection.createIndex({ email: 1 }, { unique: true });
            await collection.createIndex({ phone: 1 }, { unique: true, sparse: true });
            await collection.createIndex(
                { role: 1, isSuperAdmin: 1 },
                {
                    unique: true,
                    partialFilterExpression: { isSuperAdmin: true },
                    name: "one_owner_super_admin"
                }
            );
            await provisionDatabaseAdmin(collection);
            return collection;
        })().catch((error) => {
            usersCollectionPromise = null;
            throw error;
        });
    }
    return usersCollectionPromise;
}

async function provisionDatabaseAdmin(collection){
    const bootstrap = getAdminBootstrapConfig();
    if (!bootstrap){
        return;
    }
    const existingUser = await collection.findOne(
        { email: bootstrap.email },
        { projection: { role: 1 } }
    );
    if (existingUser){
        if (normalizeRole(existingUser.role) !== "admin"){
            console.error("[Auth] Bootstrap administrator email belongs to a non-admin account.", {
                role: normalizeRole(existingUser.role) || "unknown"
            });
            return;
        }
        return;
    }

    try{
        await collection.insertOne({
            _id: crypto.randomUUID(),
            email: bootstrap.email,
            role: "admin",
            passwordHash: await bcrypt.hash(bootstrap.password, bcryptRounds),
            createdAt: new Date(),
            permissions: []
        });
    } catch(error){
        if (error.code !== 11000){
            throw error;
        }
    }
    const createdUser = await collection.findOne(
        { email: bootstrap.email },
        { projection: { role: 1 } }
    );
    if (!createdUser || normalizeRole(createdUser.role) !== "admin"){
        throw new Error("Could not provision the configured administrator account.");
    }
}

async function readUsers(){
    const collection = await getUsersCollection();
    const users = await collection.find({}).toArray();
    return users.map((user) => ({
        id: String(user._id),
        email: normalizeEmail(user.email),
        phone: normalizePhone(user.phone),
        role: normalizeRole(user.role),
        isSuperAdmin: user.isSuperAdmin === true
            || normalizeEmail(user.email) === normalizeEmail(process.env.ADMIN_EMAIL),
        passwordHash: user.passwordHash,
        createdAt: new Date(user.createdAt || Date.now()).toISOString(),
        permissions: user.role === "staff" ? parseStaffPermissions(user.permissions) : []
    })).filter((user) => user.id && (user.email || user.phone) && user.role && user.passwordHash);
}

async function getStaffPermissions(userId){
    const collection = await getUsersCollection();
    const user = await collection.findOne(
        { _id: String(userId), role: "staff" },
        { projection: { permissions: 1 } }
    );
    return parseStaffPermissions(user?.permissions);
}

async function createDatabaseUser(user){
    const collection = await getUsersCollection();
    try{
        await collection.insertOne({
            _id: user.id,
            ...(user.email ? { email: user.email } : {}),
            ...(user.phone ? { phone: user.phone } : {}),
            role: user.role,
            passwordHash: user.passwordHash,
            createdAt: new Date(user.createdAt),
            permissions: user.role === "staff" ? user.permissions : [],
            ...(user.isSuperAdmin ? { isSuperAdmin: true } : {})
        });
        return { user };
    } catch(error){
        if (error.code === 11000){
            return { duplicate: true, skipWrite: true };
        }
        throw error;
    }
}

async function initializeUserStore(){
    await getUsersCollection();
}

function landingForRole(role){
    if (role === "admin"){
        return "/pre/admin";
    }
    return role === "staff" ? "/pre/staff#pos" : "/pre/store";
}

function getPostAuthPath(role, requestedPath){
    return role === "client" && requestedPath === "/pre/checkout"
        ? requestedPath
        : landingForRole(role);
}

function renderLogin(role, res, error = null, status = 200, next = null, options = {}){
    return res.status(status).render(`${role}/login`, {
        error,
        next,
        ...options
    });
}

function renderSignup(role, res, error = null, status = 200, next = null){
    return res.status(status).render(`${role}/signup`, { error, next });
}

async function login(req, res, role){
    const identifier = String(req.body.identifier || req.body.email || "").trim();
    const email = normalizeEmail(identifier);
    const phone = normalizePhone(identifier);
    const password = String(req.body.password || "");
    const users = await readUsers();
    const roles = role === "admin" ? ["admin", "staff"] : [role];
    const user = users.find((entry) =>
        roles.includes(entry.role)
        && ((isValidEmail(email) && entry.email === email) || (phone && entry.phone === phone))
    );

    if (!user || !await bcrypt.compare(password, user.passwordHash)){
        return renderLogin(role, res, "Email/phone or password is incorrect.", 401);
    }

    issueAuthCookie(res, user);
    const checkoutController = require("./checkoutController");
    await checkoutController.linkGuestOrdersToUser(user).catch(() => 0);
    await recordStaffSignIn(user);
    return res.redirect(getPostAuthPath(user.role, req.body.next));
}

async function createUserAccount(email, password, role, permissions = [], phone = ""){
    const user = {
        id: crypto.randomUUID(),
        email,
        phone: normalizePhone(phone),
        role,
        passwordHash: await bcrypt.hash(password, bcryptRounds),
        createdAt: new Date().toISOString(),
        permissions
    };
    return createDatabaseUser(user);
}

async function listStaffUsers(){
    return (await readUsers())
        .filter((user) => user.role === "staff")
        .map(({ id, email, createdAt, permissions }) => ({ id, email, createdAt, permissions }));
}

async function listAdminUsers(){
    return (await readUsers())
        .filter((user) => user.role === "admin")
        .map(({ id, email, createdAt, isSuperAdmin }) => ({ id, email, createdAt, isSuperAdmin }));
}

async function getOwnerAdminProfile(){
    const collection = await getUsersCollection();
    const owner = await collection.findOne({ role: "admin", isSuperAdmin: true });
    if (!owner) return null;
    return {
        id: String(owner._id),
        email: normalizeEmail(owner.email),
        createdAt: new Date(owner.createdAt || Date.now()).toISOString()
    };
}

async function updateOwnerAdminProfile(req, res, next){
    try{
        const submittedEmail = normalizeEmail(req.body?.email);
        const currentPassword = String(req.body?.currentPassword || "");
        const newPassword = String(req.body?.password || "");
        const confirmPassword = String(req.body?.confirmPassword || "");
        if (!isValidEmail(submittedEmail)){
            return res.status(400).json({ error: "Enter a valid email address." });
        }
        if (!currentPassword){
            return res.status(400).json({ error: "Enter your current password to confirm this change." });
        }
        if (newPassword && (Buffer.byteLength(newPassword, "utf8") < 8 || Buffer.byteLength(newPassword, "utf8") > 72)){
            return res.status(400).json({ error: "The new password must be 8–72 bytes." });
        }
        if (newPassword !== confirmPassword){
            return res.status(400).json({ error: "The new passwords do not match." });
        }

        const collection = await getUsersCollection();
        const currentUser = await collection.findOne({ _id: String(req.authUser.id), role: "admin" });
        if (!currentUser || !await bcrypt.compare(currentPassword, currentUser.passwordHash)){
            return res.status(401).json({ error: "Your current password is incorrect." });
        }

        const bootstrapEmail = normalizeEmail(process.env.ADMIN_EMAIL);
        const isBootstrapAdmin = normalizeEmail(currentUser.email) === bootstrapEmail;
        const isExistingOwner = currentUser.isSuperAdmin === true && !isBootstrapAdmin;
        if (!isBootstrapAdmin && !isExistingOwner){
            return res.status(403).json({ error: "Only the bootstrap administrator or owner administrator can update this login." });
        }

        const ownerAdmin = await collection.findOne({ role: "admin", isSuperAdmin: true });
        if (!ownerAdmin && !isBootstrapAdmin){
            return res.status(403).json({ error: "The owner administrator account has not been set up." });
        }
        if (ownerAdmin && !isBootstrapAdmin && String(ownerAdmin._id) !== String(currentUser._id)){
            return res.status(403).json({ error: "Only the owner administrator can update this login." });
        }
        if (!ownerAdmin && !newPassword){
            return res.status(400).json({ error: "Set a password when creating the owner administrator login." });
        }
        if (submittedEmail === bootstrapEmail && (!ownerAdmin || String(ownerAdmin._id) !== String(currentUser._id))){
            return res.status(409).json({ error: "Choose a different email to keep the .env fallback login unchanged." });
        }

        const conflictingUser = await collection.findOne({ email: submittedEmail });
        if (conflictingUser && (!ownerAdmin || String(conflictingUser._id) !== String(ownerAdmin._id))){
            return res.status(409).json({ error: "That email is already used by another account." });
        }

        const passwordHash = newPassword
            ? await bcrypt.hash(newPassword, bcryptRounds)
            : ownerAdmin.passwordHash;
        const updatedAt = new Date();
        let ownerId;
        if (ownerAdmin){
            ownerId = String(ownerAdmin._id);
            await collection.updateOne(
                { _id: ownerAdmin._id, role: "admin", isSuperAdmin: true },
                { $set: { email: submittedEmail, passwordHash, updatedAt } }
            );
        } else {
            ownerId = crypto.randomUUID();
            await collection.insertOne({
                _id: ownerId,
                email: submittedEmail,
                role: "admin",
                isSuperAdmin: true,
                passwordHash,
                createdAt: updatedAt,
                permissions: []
            });
        }

        const sessionUpdated = ownerId === String(currentUser._id);
        if (sessionUpdated){
            issueAuthCookie(res, { id: ownerId, email: submittedEmail, role: "admin", isSuperAdmin: true });
        }
        return res.json({
            success: true,
            sessionUpdated,
            ownerAdmin: {
                id: ownerId,
                email: submittedEmail,
                createdAt: new Date(ownerAdmin?.createdAt || updatedAt).toISOString(),
                isSuperAdmin: true
            }
        });
    } catch(error){
        if (error.code === 11000){
            return res.status(409).json({ error: "That email or administrator role is already in use." });
        }
        return next(error);
    }
}

async function createStaffAccount(req, res, next){
    try{
        const email = normalizeEmail(req.body?.email);
        const password = String(req.body?.password || "");
        const confirmPassword = String(req.body?.confirmPassword || "");
        if (!isValidEmail(email)){
            return res.status(400).json({ error: "Enter a valid email address." });
        }
        if (Buffer.byteLength(password, "utf8") < 8 || Buffer.byteLength(password, "utf8") > 72){
            return res.status(400).json({ error: "Staff passwords must be 8–72 bytes." });
        }
        if (password !== confirmPassword){
            return res.status(400).json({ error: "The passwords do not match." });
        }
        const submittedPermissions = req.body?.permissions === undefined
            ? DEFAULT_STAFF_PERMISSIONS
            : req.body.permissions;
        const permissionResult = validateStaffPermissions(submittedPermissions);
        if (permissionResult.error){
            return res.status(400).json({ error: permissionResult.error });
        }
        const result = await createUserAccount(email, password, "staff", permissionResult.permissions);
        if (result.duplicate){
            return res.status(409).json({ error: "An account with that email already exists." });
        }
        return res.status(201).json({
            staff: {
                id: result.user.id,
                email: result.user.email,
                createdAt: result.user.createdAt,
                permissions: result.user.permissions
            }
        });
    } catch(error){
        return next(error);
    }
}

async function updateStaffPermissions(req, res, next){
    try{
        const permissionResult = validateStaffPermissions(req.body?.permissions);
        if (permissionResult.error){
            return res.status(400).json({ error: permissionResult.error });
        }
        const collection = await getUsersCollection();
        const result = await collection.updateOne(
            { _id: String(req.params.id), role: "staff" },
            { $set: { permissions: permissionResult.permissions } }
        );
        if (!result.matchedCount){
            return res.status(404).json({ error: "Staff account not found." });
        }
        return res.json({
            staff: {
                id: String(req.params.id),
                permissions: permissionResult.permissions
            }
        });
    } catch(error){
        return next(error);
    }
}

async function deleteStaffAccount(req, res, next){
    try{
        const collection = await getUsersCollection();
        const result = await collection.deleteOne(
            { _id: String(req.params.id), role: "staff" }
        );
        if (!result.deletedCount){
            return res.status(404).json({ error: "Staff account not found." });
        }
        return res.json({ deleted: true });
    } catch(error){
        return next(error);
    }
}

async function signup(req, res, role){
    const email = normalizeEmail(req.body.email);
    const phone = normalizePhone(req.body.phone);
    const password = String(req.body.password || "");
    const confirmPassword = String(req.body.confirmPassword || "");
    const next = getPostAuthPath(role, req.body.next);
    const renderPage = (message, status = 400) => renderSignup(role, res, message, status, next);

    if (role === "client"){
        if (!isValidEmail(email) && !phone){
            return renderPage("Enter an email address or phone number.");
        }
        if (email && !isValidEmail(email)){
            return renderPage("Enter a valid email address.");
        }
        if (phone && !/^254[17]\d{8}$/.test(phone)){
            return renderPage("Enter a valid Kenyan phone number.");
        }
    } else if (!isValidEmail(email)){
        return renderPage("Enter a valid email address.");
    }
    if (Buffer.byteLength(password, "utf8") < 8){
        return renderPage("Use a password with at least 8 characters.");
    }
    if (Buffer.byteLength(password, "utf8") > 72){
        return renderPage("Password must be 72 bytes or fewer.");
    }
    if (password !== confirmPassword){
        return renderPage("The passwords do not match.");
    }

    const result = await createUserAccount(email, password, role, [], phone);
    if (result.duplicate){
        return renderPage("An account with that email already exists.", 409);
    }
    issueAuthCookie(res, result.user);
    if (role === "client"){
        const checkoutController = require("./checkoutController");
        await checkoutController.linkGuestOrdersToUser(result.user).catch(() => 0);
    }
    return res.redirect(next);
}

function showAdminLogin(req, res){
    return renderLogin("admin", res);
}

function showClientLogin(req, res){
    return renderLogin("client", res, null, 200, getPostAuthPath("client", req.query.next));
}

function showAdminSignup(req, res){
    return renderSignup("admin", res);
}

function showClientSignup(req, res){
    return renderSignup("client", res, null, 200, getPostAuthPath("client", req.query.next));
}

async function loginAdmin(req, res, next){
    return login(req, res, "admin").catch(next);
}

function loginClient(req, res, next){
    return login(req, res, "client").catch(next);
}

function signupAdmin(req, res, next){
    return signup(req, res, "admin").catch(next);
}

function signupClient(req, res, next){
    return signup(req, res, "client").catch(next);
}

async function logout(req, res){
    const user = verifyRequestUser(req);
    const requestedRole = String(req.body.role || "").trim();
    const role = requestedRole === "admin" || requestedRole === "client" || requestedRole === "staff"
        ? requestedRole
        : user?.role;
    await recordStaffSignOut(user);
    const legacyUser = role ? verifyLegacyRequestUser(req, role) : null;
    clearAuthCookie(res, role, Boolean(legacyUser));
    return res.redirect(role === "client" ? "/pre/client/login" : "/pre/admin/login");
}

module.exports = {
    initializeUserStore,
    createStaffAccount,
    deleteStaffAccount,
    getOwnerAdminProfile,
    loginAdmin,
    loginClient,
    logout,
    showAdminLogin,
    showAdminSignup,
    showClientLogin,
    showClientSignup,
    listAdminUsers,
    listStaffUsers,
    getStaffPermissions,
    signupAdmin,
    signupClient,
    updateOwnerAdminProfile,
    updateStaffPermissions
};
