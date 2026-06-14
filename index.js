require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');

const token = process.env.BOT_TOKEN || 'YOUR_BOT_TOKEN_HERE';
const adminId = parseInt(process.env.ADMIN_ID) || 0;
const currency = process.env.CURRENCY || 'Coins';
const minWithdraw = parseInt(process.env.MIN_WITHDRAW) || 100;
const referReward = parseInt(process.env.REFER_REWARD) || 10;
const dailyBonus = parseInt(process.env.DAILY_BONUS) || 5;
const webappUrl = process.env.WEBAPP_URL || 'https://your-domain.com';

// Express Setup
const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Initialize bot
const bot = new TelegramBot(token, { polling: true });

// DB Setup
const DB_FILE = './db.json';
let db = {
    users: {}, 
    channels: [], 
    links: [], 
    withdrawals: [], 
    stats: { totalPaid: 0 }
};

if (fs.existsSync(DB_FILE)) {
    try {
        db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } catch (e) {
        console.error("Error reading db.json", e);
    }
} else {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function saveDB() {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

const userStates = {};

// Express API for Web App Rewards
function verifyTelegramWebAppData(telegramInitData) {
    if (!telegramInitData) return false;
    const urlParams = new URLSearchParams(telegramInitData);
    const hash = urlParams.get('hash');
    urlParams.delete('hash');
    
    const keys = Array.from(urlParams.keys()).sort();
    const dataCheckString = keys.map(key => `${key}=${urlParams.get(key)}`).join('\n');
    
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
    const calculatedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    
    return calculatedHash === hash;
}

app.post('/api/reward', (req, res) => {
    const initData = req.body.initData;
    if (!verifyTelegramWebAppData(initData)) {
        return res.status(401).json({ success: false, message: "Unauthorized request" });
    }

    const urlParams = new URLSearchParams(initData);
    const userStr = urlParams.get('user');
    if (!userStr) return res.status(400).json({ success: false, message: "User data missing" });

    const userData = JSON.parse(userStr);
    const userId = userData.id;

    if (db.users[userId]) {
        // Prevent spamming (cooldown of 15 seconds)
        const now = Date.now();
        if (db.users[userId].lastAdAt && (now - db.users[userId].lastAdAt < 15000)) {
            return res.status(429).json({ success: false, message: "Too many requests. Please wait." });
        }

        // Add reward
        const adReward = 10; // Reward per ad view
        db.users[userId].balance += adReward;
        db.users[userId].lastAdAt = now;
        saveDB();
        
        bot.sendMessage(userId, `🎉 **Mini App Reward!**\nAapko ad dekhne ke liye ${adReward} ${currency} mile hain.`);
        return res.json({ success: true, balance: db.users[userId].balance });
    } else {
        return res.status(404).json({ success: false, message: "User not found" });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Web App Server running on port ${PORT}`);
});

// Helpers
function ensureUser(chatId, referrer = null) {
    if (!db.users[chatId]) {
        db.users[chatId] = {
            id: chatId,
            balance: 0,
            joinedAt: Date.now(),
            referrals: 0,
            referredBy: referrer,
            dailyBonusAt: 0,
            completedLinks: [],
            lastAdAt: 0
        };
        if (referrer && db.users[referrer]) {
            db.users[referrer].referrals += 1;
            db.users[referrer].balance += referReward;
            bot.sendMessage(referrer, `🎉 Naya Referral! Aapko **${referReward} ${currency}** mile hain.`, {parse_mode: 'Markdown'});
        }
        saveDB();
    }
}

async function checkMandatoryChannels(userId) {
    if (db.channels.length === 0) return true;
    for (let channel of db.channels) {
        try {
            const member = await bot.getChatMember(channel.id, userId);
            if (member.status === 'left' || member.status === 'kicked') {
                return false;
            }
        } catch (e) {
            return false;
        }
    }
    return true;
}

// Commands
bot.onText(/\/start(?:\s+(.*))?/, async (msg, match) => {
    const chatId = msg.chat.id;
    const refCode = match[1];

    if (chatId == adminId && !db.users[chatId]) ensureUser(chatId);

    if (!db.users[chatId]) {
        let referrer = null;
        if (refCode && !isNaN(refCode) && db.users[refCode] && refCode != chatId) {
            referrer = parseInt(refCode);
        }
        ensureUser(chatId, referrer);
    }

    sendMainMenu(chatId);
});

async function sendMainMenu(chatId) {
    const hasJoined = await checkMandatoryChannels(chatId);
    if (!hasJoined) {
        let buttons = db.channels.map(ch => {
            let url = ch.id.startsWith('@') ? `https://t.me/${ch.id.substring(1)}` : ch.id;
            return [{ text: `📢 Join ${ch.name}`, url: url }];
        });
        buttons.push([{ text: "✅ I have Joined", callback_data: "check_joined" }]);

        return bot.sendMessage(chatId, "⚠️ **Aapko pehle humare sabhi channels join karne honge!**\nJoin karke 'I have Joined' par click karein.", {
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: buttons }
        });
    }

    const opts = {
        parse_mode: 'Markdown',
        reply_markup: {
            keyboard: [
                [{ text: "📱 Open Mini App (Ads)" }], // NEW MINI APP BUTTON
                [{ text: "💰 Wallet" }, { text: "🔗 Refer & Earn" }],
                [{ text: "🎯 Tasks" }, { text: "🎁 Daily Bonus" }]
            ],
            resize_keyboard: true
        }
    };
    bot.sendMessage(chatId, "👋 **Welcome to Earning Bot!**\n\nYahan aap tasks aur ads dekh kar paise kama sakte hain.", opts);
}

bot.on('message', async (msg) => {
    if (!msg.text) return;
    const chatId = msg.chat.id;
    const text = msg.text;

    if (text === "📱 Open Mini App (Ads)") {
        const opts = {
            parse_mode: 'Markdown',
            reply_markup: {
                inline_keyboard: [
                    [{ text: "🚀 Start Earning", web_app: { url: webappUrl } }]
                ]
            }
        };
        bot.sendMessage(chatId, `💰 **Earning Mini App**\n\nIs app ko open karein, ads dekhein aur har baar ${currency} kamayein!`, opts);
    } else if (text === "💰 Wallet") {
        const user = db.users[chatId];
        if(!user) return;
        const msgText = `💰 **Aapka Wallet**\n\n💵 **Balance:** ${user.balance} ${currency}\n👥 **Referrals:** ${user.referrals}\n\n*Min Withdraw:* ${minWithdraw} ${currency}`;
        bot.sendMessage(chatId, msgText, {
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: [[{text: "💸 Request Withdraw", callback_data: "req_withdraw"}]] }
        });
    } else if (text === "🔗 Refer & Earn") {
        const botInfo = await bot.getMe();
        const refLink = `https://t.me/${botInfo.username}?start=${chatId}`;
        const msgText = `🔗 **Refer & Earn Program**\n\nApne dosto ko invite karein aur har invite par **${referReward} ${currency}** kamayein!\n\n**Aapka Referral Link:**\n\`${refLink}\``;
        bot.sendMessage(chatId, msgText, { parse_mode: 'Markdown' });
    } else if (text === "🎯 Tasks") {
        const opts = {
            parse_mode: 'Markdown',
            reply_markup: {
                inline_keyboard: [
                    [{text: "🌐 View Links", callback_data: "task_links"}]
                ]
            }
        };
        bot.sendMessage(chatId, "🎯 **Earning Tasks**\n\nNeeche diye gaye tasks complete karein:", opts);
    } else if (text === "🎁 Daily Bonus") {
        const user = db.users[chatId];
        if(!user) return;
        const now = Date.now();
        const oneDay = 24 * 60 * 60 * 1000;
        if (now - user.dailyBonusAt > oneDay) {
            user.balance += dailyBonus;
            user.dailyBonusAt = now;
            saveDB();
            bot.sendMessage(chatId, `🎉 **Badhai Ho!**\nAapko **${dailyBonus} ${currency}** ka daily bonus mila hai.`);
        } else {
            bot.sendMessage(chatId, "❌ Aapne aaj ka bonus already claim kar liya hai. Kal wapas aaiye!");
        }
    } else if (text === "/admin" && chatId == adminId) {
        sendAdminMenu(chatId);
    } else if (userStates[chatId]) {
        if (chatId == adminId) handleAdminState(chatId, text);
        handleUserState(chatId, text);
    }
});

function handleAdminState(chatId, text) {
    const state = userStates[chatId];
    if (!state) return;

    if (state.action === 'AWAIT_BROADCAST') {
        bot.sendMessage(chatId, "⏳ Broadcasting started...");
        let count = 0;
        Object.keys(db.users).forEach(uid => {
            bot.sendMessage(uid, text).then(() => count++).catch(()=>{});
        });
        bot.sendMessage(chatId, `✅ Broadcast finished to users.`);
        delete userStates[chatId];
    } else if (state.action === 'AWAIT_CHANNEL_ID') {
        state.data.id = text;
        state.action = 'AWAIT_CHANNEL_NAME';
        bot.sendMessage(chatId, "Please enter the channel name to display (e.g., My Channel):");
    } else if (state.action === 'AWAIT_CHANNEL_NAME') {
        db.channels.push({ id: state.data.id, name: text });
        saveDB();
        bot.sendMessage(chatId, `✅ Channel added successfully!`);
        delete userStates[chatId];
    } else if (state.action === 'AWAIT_LINK_URL') {
        state.data.url = text;
        state.action = 'AWAIT_LINK_REWARD';
        bot.sendMessage(chatId, "Please enter the reward amount for visiting this link (number):");
    } else if (state.action === 'AWAIT_LINK_REWARD') {
        const reward = parseInt(text);
        if(isNaN(reward)) return bot.sendMessage(chatId, "❌ Must be a number. Enter reward again:");
        db.links.push({ id: Date.now().toString(), url: state.data.url, reward: reward });
        saveDB();
        bot.sendMessage(chatId, `✅ Link added successfully!`);
        delete userStates[chatId];
    }
}

function handleUserState(chatId, text) {
    const state = userStates[chatId];
    if (state && state.action === 'AWAIT_WITHDRAW_DETAILS') {
        const user = db.users[chatId];
        if (user.balance < minWithdraw) {
            delete userStates[chatId];
            return bot.sendMessage(chatId, "❌ Aapka balance insufficient hai.");
        }
        const wId = 'W_' + Date.now();
        const amountReq = user.balance;
        db.withdrawals.push({
            id: wId,
            userId: chatId,
            amount: amountReq,
            status: 'Pending',
            details: text
        });
        user.balance = 0;
        saveDB();
        bot.sendMessage(chatId, `✅ **Withdrawal Request Submitted!**\n\nAapki request admin ko bhej di gayi hai.`, {parse_mode: 'Markdown'});
        
        bot.sendMessage(adminId, `🔔 **New Withdrawal Request**\n\nUser ID: ${chatId}\nAmount: ${amountReq} ${currency}\nDetails: ${text}\nID: ${wId}`, {
            reply_markup: {
                inline_keyboard: [[{text: "✅ Approve", callback_data: `approve_${wId}`}, {text: "❌ Reject", callback_data: `reject_${wId}`}]]
            }
        });
        delete userStates[chatId];
    }
}

function sendAdminMenu(chatId) {
    const opts = {
        parse_mode: 'Markdown',
        reply_markup: {
            inline_keyboard: [
                [{text: "📢 Broadcast", callback_data: "admin_broadcast"}],
                [{text: "➕ Add Channel", callback_data: "admin_add_channel"}, {text: "➖ Channels", callback_data: "admin_list_channels"}],
                [{text: "➕ Add Link", callback_data: "admin_add_link"}, {text: "➖ Links", callback_data: "admin_list_links"}],
                [{text: "📊 Stats", callback_data: "admin_stats"}]
            ]
        }
    };
    bot.sendMessage(chatId, "👑 **Admin Panel**\n\nSelect an option to manage the bot:", opts);
}

bot.on('callback_query', async (query) => {
    const data = query.data;
    const chatId = query.message.chat.id;

    bot.answerCallbackQuery(query.id);

    if (data === "check_joined") {
        const joined = await checkMandatoryChannels(chatId);
        if (joined) {
            bot.deleteMessage(chatId, query.message.message_id).catch(()=>{});
            sendMainMenu(chatId);
        } else {
            bot.sendMessage(chatId, "❌ Aapne abhi tak sabhi channels join nahi kiye hain.");
        }
    } else if (data === "task_links") {
        const user = db.users[chatId];
        const pendingLinks = db.links.filter(l => !user.completedLinks.includes(l.id));
        if (pendingLinks.length === 0) return bot.sendMessage(chatId, "❌ Koi nayi link nahi hai.");
        
        const link = pendingLinks[0];
        const opts = {
            parse_mode: 'Markdown',
            reply_markup: {
                inline_keyboard: [
                    [{text: "🔗 Open Link", url: link.url}],
                    [{text: "✅ Claim Reward", callback_data: `claim_link_${link.id}`}]
                ]
            }
        };
        bot.sendMessage(chatId, `🌐 **Visit Link Task**\n\nReward: ${link.reward} ${currency}`, opts);
    } else if (data.startsWith("claim_link_")) {
        const linkId = data.replace("claim_link_", "");
        const link = db.links.find(l => l.id === linkId);
        const user = db.users[chatId];
        if (link && !user.completedLinks.includes(linkId)) {
            user.balance += link.reward;
            user.completedLinks.push(linkId);
            saveDB();
            bot.sendMessage(chatId, `🎉 **Task Completed!**\nAapko ${link.reward} ${currency} mil gaye.`);
            bot.deleteMessage(chatId, query.message.message_id).catch(()=>{});
        }
    } else if (data === "req_withdraw") {
        const user = db.users[chatId];
        if (user.balance < minWithdraw) {
            return bot.sendMessage(chatId, `❌ **Withdrawal Failed**\nAapke paas kam se kam ${minWithdraw} ${currency} hone chahiye.`);
        }
        userStates[chatId] = { action: 'AWAIT_WITHDRAW_DETAILS' };
        bot.sendMessage(chatId, "🏦 **Withdrawal Details**\n\nKripya apni payment details enter karein:");
    } 
    // Admin
    else if (chatId == adminId) {
        if (data === "admin_broadcast") {
            userStates[chatId] = { action: 'AWAIT_BROADCAST' };
            bot.sendMessage(chatId, "📢 Send the message or ad you want to broadcast:");
        } else if (data === "admin_add_channel") {
            userStates[chatId] = { action: 'AWAIT_CHANNEL_ID', data: {} };
            bot.sendMessage(chatId, "➕ Please send the Channel ID or Username (e.g., @mychannel):");
        } else if (data === "admin_add_link") {
            userStates[chatId] = { action: 'AWAIT_LINK_URL', data: {} };
            bot.sendMessage(chatId, "➕ Please send the URL for the promotional link/ad:");
        } else if (data === "admin_list_channels") {
            if (db.channels.length === 0) return bot.sendMessage(chatId, "No channels added.");
            let text = "Channels:\n";
            db.channels.forEach((ch, idx) => text += `${idx+1}. ${ch.name} (${ch.id})\n`);
            bot.sendMessage(chatId, text);
        } else if (data === "admin_list_links") {
            if (db.links.length === 0) return bot.sendMessage(chatId, "No links added.");
            let text = "Links:\n";
            db.links.forEach((l, idx) => text += `${idx+1}. ${l.url} - ${l.reward} coins\n`);
            bot.sendMessage(chatId, text);
        } else if (data === "admin_stats") {
            const usersCount = Object.keys(db.users).length;
            bot.sendMessage(chatId, `📊 **Bot Stats**\n\nTotal Users: ${usersCount}\nTotal Paid: ${db.stats.totalPaid || 0} ${currency}`);
        } else if (data.startsWith("approve_")) {
            const wId = data.replace("approve_", "");
            const withdrawal = db.withdrawals.find(w => w.id === wId);
            if (withdrawal && withdrawal.status === 'Pending') {
                withdrawal.status = 'Approved';
                if (!db.stats) db.stats = { totalPaid: 0 };
                db.stats.totalPaid += withdrawal.amount;
                saveDB();
                bot.sendMessage(withdrawal.userId, `✅ **Withdrawal Approved!**\nAapka ${withdrawal.amount} ${currency} bhej diya gaya hai.`);
                bot.editMessageText("✅ Approved", {chat_id: chatId, message_id: query.message.message_id}).catch(()=>{});
            }
        } else if (data.startsWith("reject_")) {
            const wId = data.replace("reject_", "");
            const withdrawal = db.withdrawals.find(w => w.id === wId);
            if (withdrawal && withdrawal.status === 'Pending') {
                withdrawal.status = 'Rejected';
                const user = db.users[withdrawal.userId];
                if (user) user.balance += withdrawal.amount;
                saveDB();
                bot.sendMessage(withdrawal.userId, `❌ **Withdrawal Rejected!**\nAapka amount refund kar diya gaya hai.`);
                bot.editMessageText("❌ Rejected", {chat_id: chatId, message_id: query.message.message_id}).catch(()=>{});
            }
        }
    }
});

console.log("Earning Bot with Web App started!");
