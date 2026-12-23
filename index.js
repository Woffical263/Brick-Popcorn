const {
    Client,
    GatewayIntentBits,
    Partials,
    REST,
    Routes,
    SlashCommandBuilder,
    EmbedBuilder,
    PermissionFlagsBits
} = require("discord.js");

const { initializeDatabase, pool } = require("./database/database");

const BRICKKERNEL_ID =
    process.env.BRICKKERNEL_ID || "1386324047541043353";

const DAILY_REWARD = 10;
const DAILY_COOLDOWN = 24 * 60 * 60 * 1000;
const REACTION_REWARD = 1;
const BOOST_DURATION = 60 * 60 * 1000;

const SHOP_ITEMS = {
    boost2: {
        name: "2x Boost",
        price: 50,
        multiplier: 2
    },
    boost3: {
        name: "3x Boost",
        price: 100,
        multiplier: 3
    },
    extra_daily: {
        name: "Extra Daily Claim",
        price: 30
    }
};

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions
    ],
    partials: [
        Partials.Message,
        Partials.Channel,
        Partials.Reaction,
        Partials.User
    ]
});

function getMultiplier(wins) {
    if (wins <= 0) return 1;
    return Math.min(3, 1 + (wins - 1) * 0.5);
}

function formatPopcorn(amount) {
    return Number(amount).toFixed(1).replace(/\.0$/, "");
}

function getActiveBoost(inventory) {
    if (
        Number(inventory.active_boost_expires_at || 0) >
        Date.now()
    ) {
        return Number(inventory.active_boost_multiplier);
    }

    return 1;
}

function getRemainingBoost(inventory) {
    return Number(inventory.active_boost_expires_at || 0);
}

// SLASH COMMANDS
const commands = [
    new SlashCommandBuilder()
        .setName("balance")
        .setDescription("Check your Brick Popcorn balance."),

    new SlashCommandBuilder()
        .setName("leaderboard")
        .setDescription("View the global Brick Popcorn leaderboard."),

    new SlashCommandBuilder()
        .setName("pay")
        .setDescription("Send popcorn to another player.")
        .addUserOption(option =>
            option
                .setName("user")
                .setDescription("The player receiving your popcorn.")
                .setRequired(true)
        )
        .addIntegerOption(option =>
            option
                .setName("amount")
                .setDescription("How much popcorn to send.")
                .setMinValue(1)
                .setMaxValue(1000000)
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName("work")
        .setDescription("Work for a random amount of Brick Popcorn."),

    new SlashCommandBuilder()
        .setName("profile")
        .setDescription("View a Brick Popcorn player profile.")
        .addUserOption(option =>
            option
                .setName("user")
                .setDescription("Whose profile to view.")
                .setRequired(false)
        ),
        
    new SlashCommandBuilder()
        .setName("guess")
        .setDescription("Guess the hidden number between 1 and 100.")
        .addIntegerOption(option =>
            option
                .setName("number")
                .setDescription("Your guess (leave empty to start a game).")
                .setMinValue(1)
                .setMaxValue(100)
                .setRequired(false)
        ),

    new SlashCommandBuilder()
        .setName("coinflip")
        .setDescription("Flip a coin and try to win Brick Popcorn.")
        .addStringOption(option =>
            option
                .setName("choice")
                .setDescription("Choose heads or tails.")
                .setRequired(true)
                .addChoices(
                    { name: "Heads", value: "heads" },
                    { name: "Tails", value: "tails" }
                )
        )
        .addIntegerOption(option =>
            option
                .setName("bet")
                .setDescription("Amount to bet (minimum 10 🍿).")
                .setMinValue(10)
                .setMaxValue(1000000)
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName("daily")
        .setDescription("Claim your daily Brick Popcorn!")
        .addBooleanOption(option =>
            option
                .setName("extra")
                .setDescription("Redeem a purchased extra daily claim.")
                .setRequired(false)
        ),

    new SlashCommandBuilder()
        .setName("shop")
        .setDescription("Browse the Brick Popcorn shop."),

    new SlashCommandBuilder()
        .setName("buy")
        .setDescription("Purchase something from the shop.")
        .addStringOption(option =>
            option
                .setName("item")
                .setDescription("Choose an item to purchase.")
                .setRequired(true)
                .addChoices(
                    { name: "2x Boost - 50 🍿", value: "boost2" },
                    { name: "3x Boost - 100 🍿", value: "boost3" },
                    { name: "Extra Daily Claim - 30 🍿", value: "extra_daily" }
                )
        ),

    new SlashCommandBuilder()
        .setName("inventory")
        .setDescription("View your Brick Popcorn inventory."),

    new SlashCommandBuilder()
        .setName("addroleaward")
        .setDescription("Add a server role to the popcorn shop.")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addRoleOption(option =>
            option
                .setName("role")
                .setDescription("The role players can purchase.")
                .setRequired(true)
        )
        .addIntegerOption(option =>
            option
                .setName("price")
                .setDescription("How much popcorn the role costs.")
                .setMinValue(1)
                .setMaxValue(1000000)
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName("removeroleaward")
        .setDescription("Remove a role from the server popcorn shop.")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
        .addRoleOption(option =>
            option
                .setName("role")
                .setDescription("The role to remove from the shop.")
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName("buyrole")
        .setDescription("Purchase a server role using your popcorn.")
        .addRoleOption(option =>
            option
                .setName("role")
                .setDescription("The shop role you want to purchase.")
                .setRequired(true)
        ),

    new SlashCommandBuilder()
        .setName("setchannel")
        .setDescription("Set the Brick Popcorn announcement channel.")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    new SlashCommandBuilder()
        .setName("disablechannel")
        .setDescription("Disable the dedicated announcement channel.")
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)

].map(command => command.toJSON());

// DATABASE SETUP
async function setupDatabase() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS wallets (
            user_id VARCHAR(32) PRIMARY KEY,
            balance DECIMAL(12,1) NOT NULL DEFAULT 0,
            daily_last_claim BIGINT DEFAULT NULL
        )
    `);

    await pool.query(`
        ALTER TABLE wallets
        MODIFY balance DECIMAL(12,1) NOT NULL DEFAULT 0
    `);

    const [workColumn] = await pool.query(
        "SHOW COLUMNS FROM wallets LIKE 'work_last_claim'"
    );

    if (workColumn.length === 0) {
        await pool.query(
            "ALTER TABLE wallets ADD COLUMN work_last_claim BIGINT DEFAULT NULL"
        );
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS guess_games (
            user_id VARCHAR(32) PRIMARY KEY,
            target_number INT NOT NULL DEFAULT 0,
            attempts INT NOT NULL DEFAULT 0,
            expires_at BIGINT NOT NULL DEFAULT 0,
            cooldown_until BIGINT NOT NULL DEFAULT 0
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS guild_settings (
            guild_id VARCHAR(32) PRIMARY KEY,
            announcement_channel_id VARCHAR(32) NOT NULL
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS guild_shop_roles (
            guild_id VARCHAR(32) NOT NULL,
            role_id VARCHAR(32) NOT NULL,
            price INT NOT NULL,
            created_by VARCHAR(32) NOT NULL,
            created_at BIGINT NOT NULL,
            PRIMARY KEY (guild_id, role_id)
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS processed_messages (
            message_id VARCHAR(32) PRIMARY KEY,
            guild_id VARCHAR(32) NOT NULL,
            winner_id VARCHAR(32) NOT NULL,
            channel_id VARCHAR(32) NOT NULL,
            created_at BIGINT NOT NULL
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS first_popper_state (
            id INT PRIMARY KEY,
            current_winner_id VARCHAR(32) DEFAULT NULL,
            consecutive_wins INT NOT NULL DEFAULT 0
        )
    `);

    await pool.execute(`
        INSERT IGNORE INTO first_popper_state
            (id, current_winner_id, consecutive_wins)
        VALUES (1, NULL, 0)
    `);

    // PERSONAL SHOP INVENTORY
    await pool.query(`
        CREATE TABLE IF NOT EXISTS shop_inventory (
            user_id VARCHAR(32) PRIMARY KEY,
            active_boost_multiplier DECIMAL(3,1) NOT NULL DEFAULT 1.0,
            active_boost_expires_at BIGINT DEFAULT NULL,
            extra_daily_claims INT NOT NULL DEFAULT 0
        )
    `);

    console.log("🍿 Economy database tables ready!");
}

// REGISTER COMMANDS
async function registerCommands() {
    const rest = new REST({ version: "10" })
        .setToken(process.env.DISCORD_TOKEN);

    await rest.put(
        Routes.applicationCommands(client.user.id),
        { body: commands }
    );

    console.log("🍿 Slash commands registered!");
}

// START BOT
async function startBot() {
    try {
        console.log("🍿 Starting Brick Popcorn...");

        if (!process.env.DISCORD_TOKEN) {
            throw new Error("DISCORD_TOKEN is missing!");
        }

        await initializeDatabase();
        await setupDatabase();

        await client.login(process.env.DISCORD_TOKEN);

    } catch (error) {
        console.error("❌ Failed to start Brick Popcorn:", error);
        process.exit(1);
    }
}

client.once("clientReady", async () => {
    console.log(`🍿 Brick Popcorn is online as ${client.user.tag}!`);

    try {
        await registerCommands();
    } catch (error) {
        console.error("❌ Failed to register commands:", error);
    }
});

// COMMAND HANDLING
client.on("interactionCreate", async interaction => {
    if (!interaction.isChatInputCommand()) return;

    try {

        // BricKernel is the game target, not an economy player.
        const playerOnlyCommands = [
            "pay", "work", "daily", "buy", "buyrole", "guess", "coinflip"
        ];

        if (interaction.user.id === BRICKKERNEL_ID &&
            playerOnlyCommands.includes(interaction.commandName)) {
            return interaction.reply({
                content: "🍿 BricKernel is the popcorn game host and can't play the economy games!",
                ephemeral: true
            });
        }

        // BALANCE
        if (interaction.commandName === "balance") {
            const [rows] = await pool.execute(
                "SELECT balance FROM wallets WHERE user_id = ?",
                [interaction.user.id]
            );

            const balance = rows.length
                ? formatPopcorn(rows[0].balance)
                : "0";

            const embed = new EmbedBuilder()
                .setColor(0xF1C40F)
                .setTitle("🍿 Your Popcorn Balance")
                .setDescription(
                    `${interaction.user} owns **${balance} 🍿**!`
                )
                .setFooter({ text: "Brick Popcorn Economy" })
                .setTimestamp();

            await interaction.reply({ embeds: [embed] });
        }

        // LEADERBOARD
        else if (interaction.commandName === "leaderboard") {
            const [topPlayers] = await pool.execute(
                `SELECT user_id, balance
                 FROM wallets
                 ORDER BY balance DESC, user_id ASC
                 LIMIT 10`
            );

            const [ownRows] = await pool.execute(
                `SELECT balance
                 FROM wallets
                 WHERE user_id = ?`,
                [interaction.user.id]
            );

            let description = "";

            if (topPlayers.length === 0) {
                description = "Nobody has earned popcorn yet!";
            } else {
                for (let i = 0; i < topPlayers.length; i++) {
                    const player = topPlayers[i];

                    let medal = `**#${i + 1}**`;

                    if (i === 0) medal = "🥇";
                    else if (i === 1) medal = "🥈";
                    else if (i === 2) medal = "🥉";

                    let username = `<@${player.user_id}>`;

                    description +=
                        `${medal} ${username} — **${formatPopcorn(player.balance)} 🍿**\n`;
                }
            }

            const embed = new EmbedBuilder()
                .setColor(0xF1C40F)
                .setTitle("🏆 Brick Popcorn Leaderboard")
                .setDescription(description)
                .setFooter({
                    text: "Global rankings • Brick Popcorn Economy"
                })
                .setTimestamp();

            if (ownRows.length > 0) {
                const balance = Number(ownRows[0].balance);

                const [rankRows] = await pool.execute(
                    `SELECT COUNT(*) + 1 AS player_rank
                     FROM wallets
                     WHERE balance > ?
                        OR (balance = ? AND user_id < ?)`,
                    [
                        ownRows[0].balance,
                        ownRows[0].balance,
                        interaction.user.id
                    ]
                );

                const rank = Number(rankRows[0].player_rank);

                if (rank > 10) {
                    embed.addFields({
                        name: "📊 Your Position",
                        value:
                            `**#${rank}** — ${formatPopcorn(balance)} 🍿`
                    });
                }
            } else {
                embed.addFields({
                    name: "📊 Your Position",
                    value: "You don't have a popcorn wallet yet!"
                });
            }

            await interaction.reply({ embeds: [embed] });
        }

        // PAY
        else if (interaction.commandName === "pay") {
            const recipient = interaction.options.getUser("user");
            const amount = interaction.options.getInteger("amount");

            if (recipient.id === interaction.user.id) {
                return interaction.reply({
                    content: "❌ You can't send popcorn to yourself.",
                    ephemeral: true
                });
            }

            if (recipient.bot) {
                return interaction.reply({
                    content: "❌ You can't send popcorn to a bot.",
                    ephemeral: true
                });
            }

            const connection = await pool.getConnection();

            try {
                await connection.beginTransaction();

                await connection.execute(
                    `INSERT IGNORE INTO wallets (user_id, balance)
                     VALUES (?, 0), (?, 0)`,
                    [interaction.user.id, recipient.id]
                );

                // Lock both wallets in a consistent order to reduce deadlocks.
                const userIds = [interaction.user.id, recipient.id].sort();

                const [walletRows] = await connection.execute(
                    `SELECT user_id, balance
                     FROM wallets
                     WHERE user_id IN (?, ?)
                     ORDER BY user_id
                     FOR UPDATE`,
                    userIds
                );

                const senderWallet = walletRows.find(
                    row => row.user_id === interaction.user.id
                );

                const senderBalance = Number(senderWallet.balance);

                if (senderBalance < amount) {
                    await connection.rollback();

                    return interaction.reply({
                        content:
                            `❌ You only have **${formatPopcorn(senderBalance)} 🍿**, ` +
                            `so you can't send **${amount} 🍿**.`,
                        ephemeral: true
                    });
                }

                await connection.execute(
                    `UPDATE wallets
                     SET balance = balance - ?
                     WHERE user_id = ?`,
                    [amount, interaction.user.id]
                );

                await connection.execute(
                    `UPDATE wallets
                     SET balance = balance + ?
                     WHERE user_id = ?`,
                    [amount, recipient.id]
                );

                await connection.commit();

                const embed = new EmbedBuilder()
                    .setColor(0x2ECC71)
                    .setTitle("🍿 Popcorn Sent!")
                    .setDescription(
                        `${interaction.user} sent **${amount} 🍿** to ${recipient}!

` +
                        `**Your remaining balance:** ` +
                        `**${formatPopcorn(senderBalance - amount)} 🍿**`
                    )
                    .setFooter({ text: "Brick Popcorn Economy" })
                    .setTimestamp();

                await interaction.reply({ embeds: [embed] });

            } catch (error) {
                await connection.rollback();
                throw error;
            } finally {
                connection.release();
            }
        }

        // GUESS THE NUMBER
        else if (interaction.commandName === "guess") {
            const guess = interaction.options.getInteger("number");
            const now = Date.now();
            const [rows] = await pool.execute(
                `SELECT * FROM guess_games WHERE user_id = ?`,
                [interaction.user.id]
            );
            const game = rows[0];

            if (game && Number(game.cooldown_until) > now) {
                const minutes = Math.ceil((Number(game.cooldown_until) - now) / 60000);
                return interaction.reply({
                    content: `⏳ Your next number game is available in **${minutes} minute(s)**.`,
                    ephemeral: true
                });
            }

            const active = game && Number(game.target_number) > 0 && Number(game.expires_at) > now;

            if (guess === null) {
                if (active) {
                    return interaction.reply({
                        content: `🎯 You already have a game running! Guess between **1 and 100** using \`/guess number:<your guess>\`.
Attempts used: **${Number(game.attempts)}/5**.`,
                        ephemeral: true
                    });
                }

                const target = Math.floor(Math.random() * 100) + 1;
                await pool.execute(
                    `INSERT INTO guess_games (user_id, target_number, attempts, expires_at, cooldown_until)
                     VALUES (?, ?, 0, ?, 0)
                     ON DUPLICATE KEY UPDATE target_number = VALUES(target_number), attempts = 0, expires_at = VALUES(expires_at)`,
                    [interaction.user.id, target, now + 10 * 60 * 1000]
                );

                return interaction.reply({
                    content: "🎯 **Number Guess started!** I'm thinking of a number between **1 and 100**. You have **5 attempts**. Use `/guess number:<your guess>` to make your first guess!",
                    ephemeral: true
                });
            }

            if (!active) {
                return interaction.reply({
                    content: "❌ You don't have an active game. Start one with `/guess`!",
                    ephemeral: true
                });
            }

            const attempts = Number(game.attempts) + 1;
            const target = Number(game.target_number);

            if (guess === target) {
                const reward = 20;
                await pool.execute(
                    `INSERT INTO wallets (user_id, balance) VALUES (?, ?)
                     ON DUPLICATE KEY UPDATE balance = balance + VALUES(balance)`,
                    [interaction.user.id, reward]
                );
                await pool.execute(
                    `UPDATE guess_games SET target_number = 0, attempts = 0, expires_at = 0, cooldown_until = ? WHERE user_id = ?`,
                    [now + 5 * 60 * 1000, interaction.user.id]
                );
                return interaction.reply({
                    content: `🎉 **Correct!** The number was **${target}**. You earned **${reward} 🍿**! You can play again in 5 minutes.`,
                });
            }

            if (attempts >= 5) {
                await pool.execute(
                    `UPDATE guess_games SET target_number = 0, attempts = 0, expires_at = 0, cooldown_until = ? WHERE user_id = ?`,
                    [now + 5 * 60 * 1000, interaction.user.id]
                );
                return interaction.reply({
                    content: `❌ **Out of attempts!** The number was **${target}**. Better luck next time! You can play again in 5 minutes.`
                });
            }

            await pool.execute(
                `UPDATE guess_games SET attempts = ? WHERE user_id = ?`,
                [attempts, interaction.user.id]
            );
            const hint = guess < target ? "Too low! ⬆️" : "Too high! ⬇️";
            return interaction.reply({
                content: `❌ ${hint} **${5 - attempts} attempt(s)** remaining.`,
                ephemeral: true
            });
        }

        // COIN FLIP
        else if (interaction.commandName === "coinflip") {
            const choice = interaction.options.getString("choice");
            const bet = interaction.options.getInteger("bet");
            const flip = Math.random() < 0.5 ? "heads" : "tails";
            const connection = await pool.getConnection();

            try {
                await interaction.deferReply();
                await connection.beginTransaction();
                await connection.execute(
                    `INSERT IGNORE INTO wallets (user_id, balance) VALUES (?, 0)`,
                    [interaction.user.id]
                );
                const [walletRows] = await connection.execute(
                    `SELECT balance FROM wallets WHERE user_id = ? FOR UPDATE`,
                    [interaction.user.id]
                );
                const balance = Number(walletRows[0].balance);

                if (bet > balance) {
                    await connection.rollback();
                    return interaction.reply({
                        content: `❌ You only have **${formatPopcorn(balance)} 🍿**. Your bet can't be higher than your balance.`,
                        ephemeral: true
                    });
                }

                const won = choice === flip;
                const change = won ? bet : -Math.floor(bet / 2);
                const newBalance = balance + change;
                await connection.execute(
                    `UPDATE wallets SET balance = ? WHERE user_id = ?`,
                    [newBalance, interaction.user.id]
                );
                await connection.commit();

                const embed = new EmbedBuilder()
                    .setColor(won ? 0x2ECC71 : 0xE74C3C)
                    .setTitle(won ? "🪙 Coin Flip — You Won!" : "🪙 Coin Flip — Not This Time!")
                    .setDescription(
                        `You chose **${choice}**. The coin landed on **${flip}**.\n\n` +
                        (won
                            ? `You won **+${formatPopcorn(change)} 🍿**!`
                            : `You lost **${formatPopcorn(Math.abs(change))} 🍿** (half your bet).`) +
                        `\n\n**New balance:** ${formatPopcorn(newBalance)} 🍿`
                    )
                    .setFooter({ text: `Bet: ${bet} 🍿 • Wrong guess loses half the bet` })
                    .setTimestamp();

                await interaction.reply({ embeds: [embed] });
            } catch (error) {
                await connection.rollback();
                throw error;
            } finally {
                connection.release();
            }
        }

        // WORK
        else if (interaction.commandName === "work") {
            const connection = await pool.getConnection();

            const positiveMessages = [
                "🍿 You helped pack the fresh Brick Popcorn!",
                "📦 You delivered a big order of popcorn!",
                "⭐ You helped the popcorn crew and got a tip!",
                "🎟️ You worked the popcorn stand during a busy show!",
                "🚚 You delivered popcorn supplies across town!"
            ];

            const negativeMessages = [
                "🔥 You burnt the Brick Popcorn!",
                "😵 You dropped a whole box of popcorn!",
                "📦 You mixed up an order and had to pay for it!",
                "🧹 You accidentally knocked over the popcorn display!",
                "💥 The popcorn machine jammed. What a mess!"
            ];

            const neutralMessages = [
                "📋 You organized the popcorn inventory. No pay this time!",
                "🧽 You cleaned the popcorn counter. It was volunteer work!",
                "🕒 You finished your shift, but there was no bonus today."
            ];

            try {
                await interaction.deferReply();
                await connection.beginTransaction();

                const [stateRows] = await connection.execute(
                    `SELECT consecutive_wins
                     FROM first_popper_state
                     WHERE id = 1
                     FOR SHARE`
                );

                const popperMultiplier = getMultiplier(
                    Number(stateRows[0].consecutive_wins)
                );

                await connection.execute(
                    `INSERT IGNORE INTO wallets (user_id, balance)
                     VALUES (?, 0)`,
                    [interaction.user.id]
                );

                await connection.execute(
                    `INSERT IGNORE INTO shop_inventory (user_id)
                     VALUES (?)`,
                    [interaction.user.id]
                );

                const [inventoryRows] = await connection.execute(
                    `SELECT *
                     FROM shop_inventory
                     WHERE user_id = ?
                     FOR UPDATE`,
                    [interaction.user.id]
                );

                const inventory = inventoryRows[0];
                const boostMultiplier = getActiveBoost(inventory);

                const [walletRows] = await connection.execute(
                    `SELECT balance, work_last_claim
                     FROM wallets
                     WHERE user_id = ?
                     FOR UPDATE`,
                    [interaction.user.id]
                );

                const wallet = walletRows[0];
                const now = Date.now();
                const lastWork = Number(wallet.work_last_claim || 0);
                const workCooldown = 60 * 60 * 1000;

                if (lastWork && now - lastWork < workCooldown) {
                    await connection.rollback();

                    const remaining = workCooldown - (now - lastWork);
                    const minutes = Math.ceil(remaining / 60000);

                    return interaction.reply({
                        content:
                            `⏳ You've already worked recently! ` +
                            `Try again in **${minutes} minute(s)**.`,
                        ephemeral: true
                    });
                }

                const outcome = Math.floor(Math.random() * 41) - 20;
                const currentBalance = Number(wallet.balance);
                let change = 0;
                let message = "";
                let multiplierText = "";

                if (outcome > 0) {
                    const totalMultiplier =
                        popperMultiplier * boostMultiplier;

                    change = outcome * totalMultiplier;
                    message = positiveMessages[
                        Math.floor(Math.random() * positiveMessages.length)
                    ];
                    multiplierText =
                        `
**First Popper multiplier:** ${popperMultiplier}x` +
                        `
**Shop boost:** ${boostMultiplier}x` +
                        `
**Combined multiplier:** ${totalMultiplier}x`;
                } else if (outcome < 0) {
                    change = -Math.min(Math.abs(outcome), currentBalance);
                    message = negativeMessages[
                        Math.floor(Math.random() * negativeMessages.length)
                    ];
                } else {
                    message = neutralMessages[
                        Math.floor(Math.random() * neutralMessages.length)
                    ];
                }

                const newBalance = Math.max(0, currentBalance + change);

                await connection.execute(
                    `UPDATE wallets
                     SET balance = ?,
                         work_last_claim = ?
                     WHERE user_id = ?`,
                    [newBalance, now, interaction.user.id]
                );

                await connection.commit();

                const resultText = change > 0
                    ? `You earned **+${formatPopcorn(change)} 🍿**!`
                    : change < 0
                        ? `You lost **-${formatPopcorn(Math.abs(change))} 🍿**!`
                        : "You earned **0 🍿**!";

                const embed = new EmbedBuilder()
                    .setColor(
                        change > 0 ? 0x2ECC71 :
                        change < 0 ? 0xE74C3C : 0x95A5A6
                    )
                    .setTitle("🧰 Work Results")
                    .setDescription(
                        `${message}

${resultText}` +
                        `${multiplierText}

` +
                        `**New balance:** ${formatPopcorn(newBalance)} 🍿`
                    )
                    .setFooter({ text: "You can work again in 1 hour." })
                    .setTimestamp();

                await interaction.reply({ embeds: [embed] });

            } catch (error) {
                await connection.rollback();
                throw error;
            } finally {
                connection.release();
            }
        }

        // PROFILE
        else if (interaction.commandName === "profile") {
            const target = interaction.options.getUser("user") || interaction.user;

            const [walletRows] = await pool.execute(
                `SELECT balance
                 FROM wallets
                 WHERE user_id = ?`,
                [target.id]
            );

            const [inventoryRows] = await pool.execute(
                `SELECT *
                 FROM shop_inventory
                 WHERE user_id = ?`,
                [target.id]
            );

            const [stateRows] = await pool.execute(
                `SELECT current_winner_id, consecutive_wins
                 FROM first_popper_state
                 WHERE id = 1`
            );

            const balance = walletRows.length
                ? Number(walletRows[0].balance)
                : 0;

            let rankText = "Unranked";

            if (walletRows.length) {
                const [rankRows] = await pool.execute(
                    `SELECT COUNT(*) + 1 AS player_rank
                     FROM wallets
                     WHERE balance > ?
                        OR (balance = ? AND user_id < ?)`,
                    [walletRows[0].balance, walletRows[0].balance, target.id]
                );

                rankText = `#${Number(rankRows[0].player_rank)}`;
            }

            const inventory = inventoryRows[0] || {
                active_boost_multiplier: 1,
                active_boost_expires_at: null,
                extra_daily_claims: 0
            };

            const boostMultiplier = getActiveBoost(inventory);
            const boostExpiry = getRemainingBoost(inventory);

            const streak = stateRows.length &&
                stateRows[0].current_winner_id === target.id
                ? Number(stateRows[0].consecutive_wins)
                : 0;

            const boostText = boostMultiplier > 1
                ? `**${boostMultiplier}x** (expires <t:${Math.floor(boostExpiry / 1000)}:R>)`
                : "None active";

            const embed = new EmbedBuilder()
                .setColor(0xF1C40F)
                .setTitle(`🍿 ${target.username}'s Brick Popcorn Profile`)
                .setThumbnail(target.displayAvatarURL())
                .addFields(
                    {
                        name: "💰 Wallet Balance",
                        value: `**${formatPopcorn(balance)} 🍿**`,
                        inline: true
                    },
                    {
                        name: "🏆 Global Rank",
                        value: `**${rankText}**`,
                        inline: true
                    },
                    {
                        name: "🔥 First Popper Streak",
                        value: `**${streak} win(s)**`,
                        inline: true
                    },
                    {
                        name: "⚡ Active Shop Boost",
                        value: boostText,
                        inline: false
                    },
                    {
                        name: "🎁 Extra Daily Claims",
                        value: `**${Number(inventory.extra_daily_claims)}** available`,
                        inline: true
                    }
                )
                .setFooter({ text: "Brick Popcorn Economy" })
                .setTimestamp();

            await interaction.reply({ embeds: [embed] });
        }

        // DAILY
        else if (interaction.commandName === "daily") {
            const extra = interaction.options.getBoolean("extra") || false;

            const connection = await pool.getConnection();

            try {
                await connection.beginTransaction();

                // Lock global competition state first.
                const [stateRows] = await connection.execute(
                    `SELECT consecutive_wins
                     FROM first_popper_state
                     WHERE id = 1
                     FOR SHARE`
                );

                const wins = Number(stateRows[0].consecutive_wins);
                const popperMultiplier = getMultiplier(wins);

                await connection.execute(
                    `INSERT IGNORE INTO wallets (user_id, balance)
                     VALUES (?, 0)`,
                    [interaction.user.id]
                );

                await connection.execute(
                    `INSERT IGNORE INTO shop_inventory (user_id)
                     VALUES (?)`,
                    [interaction.user.id]
                );

                const [inventoryRows] = await connection.execute(
                    `SELECT *
                     FROM shop_inventory
                     WHERE user_id = ?
                     FOR UPDATE`,
                    [interaction.user.id]
                );

                const inventory = inventoryRows[0];
                const boostMultiplier = getActiveBoost(inventory);

                const [walletRows] = await connection.execute(
                    `SELECT balance, daily_last_claim
                     FROM wallets
                     WHERE user_id = ?
                     FOR UPDATE`,
                    [interaction.user.id]
                );

                const wallet = walletRows[0];
                const now = Date.now();

                if (extra) {
                    if (Number(inventory.extra_daily_claims) <= 0) {
                        await connection.rollback();

                        return interaction.reply({
                            content:
                                "❌ You don't have any extra daily claims! " +
                                "Purchase one from `/shop`.",
                            ephemeral: true
                        });
                    }

                    await connection.execute(
                        `UPDATE shop_inventory
                         SET extra_daily_claims = extra_daily_claims - 1
                         WHERE user_id = ?`,
                        [interaction.user.id]
                    );

                } else {
                    const lastClaim = Number(wallet.daily_last_claim || 0);

                    if (lastClaim && now - lastClaim < DAILY_COOLDOWN) {
                        await connection.rollback();

                        const remaining =
                            DAILY_COOLDOWN - (now - lastClaim);

                        const hours = Math.floor(remaining / 3600000);
                        const minutes = Math.ceil(
                            (remaining % 3600000) / 60000
                        );

                        return interaction.reply({
                            content:
                                `⏳ You've already claimed your daily reward! ` +
                                `Come back in **${hours}h ${minutes}m**.\n` +
                                `Purchased extra claims can be redeemed with /daily extra:true.`,
                            ephemeral: true
                        });
                    }
                }

                const totalMultiplier =
                    popperMultiplier * boostMultiplier;

                const reward = DAILY_REWARD * totalMultiplier;

                if (extra) {
                    await connection.execute(
                        `UPDATE wallets
                         SET balance = balance + ?
                         WHERE user_id = ?`,
                        [reward, interaction.user.id]
                    );
                } else {
                    await connection.execute(
                        `UPDATE wallets
                         SET balance = balance + ?,
                             daily_last_claim = ?
                         WHERE user_id = ?`,
                        [reward, now, interaction.user.id]
                    );
                }

                await connection.commit();

                const newBalance = Number(wallet.balance) + reward;

                const embed = new EmbedBuilder()
                    .setColor(0xF1C40F)
                    .setTitle(
                        extra
                            ? "🍿 Extra Daily Claimed!"
                            : "🍿 Daily Reward Claimed!"
                    )
                    .setDescription(
                        `You received **${formatPopcorn(reward)} 🍿**!\n\n` +
                        `First Popper multiplier: **${popperMultiplier}x**\n` +
                        `Shop boost: **${boostMultiplier}x**\n` +
                        `Combined multiplier: **${totalMultiplier}x**\n\n` +
                        `Your new balance is **${formatPopcorn(newBalance)} 🍿**.`
                    )
                    .setFooter({ text: "Brick Popcorn Economy" })
                    .setTimestamp();

                await interaction.reply({ embeds: [embed] });

            } catch (error) {
                await connection.rollback();
                throw error;
            } finally {
                connection.release();
            }
        }

        // SHOP
        else if (interaction.commandName === "shop") {
            let roleSection = "";

            if (interaction.guild) {
                const [roleRows] = await pool.execute(
                    `SELECT role_id, price
                     FROM guild_shop_roles
                     WHERE guild_id = ?
                     ORDER BY price ASC`,
                    [interaction.guild.id]
                );

                const availableRoles = roleRows.filter(row =>
                    interaction.guild.roles.cache.has(row.role_id)
                );

                if (availableRoles.length) {
                    roleSection = "\n\n**🎭 Server Role Rewards**\n" +
                        availableRoles.map(row =>
                            `<@&${row.role_id}> — **${Number(row.price)} 🍿**`
                        ).join("\n") +
                        "\nUse `/buyrole` to purchase a role.";
                }
            }

            const embed = new EmbedBuilder()
                .setColor(0xF1C40F)
                .setTitle("🍿 Brick Popcorn Shop")
                .setDescription(
                    "Spend your popcorn on rewards and boosts!\n\n" +
                    "**2x Boost — 50 🍿**\n" +
                    "Double your rewards for 1 hour.\n\n" +
                    "**3x Boost — 100 🍿**\n" +
                    "Triple your rewards for 1 hour.\n\n" +
                    "**Extra Daily Claim — 30 🍿**\n" +
                    "Purchase another daily reward of 10 🍿.\n\n" +
                    "Use `/buy` to purchase an item." + roleSection
                )
                .setFooter({
                    text: "Server role rewards are permanent unless removed by server staff."
                });

            await interaction.reply({ embeds: [embed] });
        }

        // ADD SERVER ROLE AWARD (MANAGE ROLES)
        else if (interaction.commandName === "addroleaward") {
            if (!interaction.guild) {
                return interaction.reply({ content: "❌ Use this command inside a server.", ephemeral: true });
            }

            const role = interaction.options.getRole("role");
            const price = interaction.options.getInteger("price");
            const botMember = interaction.guild.members.me ||
                await interaction.guild.members.fetchMe();

            if (role.id === interaction.guild.id || role.managed ||
                role.position >= botMember.roles.highest.position) {
                return interaction.reply({
                    content: "❌ I can't sell that role. Choose a normal role that is below my highest role.",
                    ephemeral: true
                });
            }

            if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
                return interaction.reply({
                    content: "❌ I need the **Manage Roles** permission to award shop roles.",
                    ephemeral: true
                });
            }

            await pool.execute(
                `INSERT INTO guild_shop_roles
                    (guild_id, role_id, price, created_by, created_at)
                 VALUES (?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE
                    price = VALUES(price), created_by = VALUES(created_by), created_at = VALUES(created_at)`,
                [interaction.guild.id, role.id, price, interaction.user.id, Date.now()]
            );

            await interaction.reply({
                content: `✅ Added ${role} to this server's popcorn shop for **${price} 🍿**.`,
                allowedMentions: { roles: [] }
            });
        }

        // REMOVE SERVER ROLE AWARD (MANAGE ROLES)
        else if (interaction.commandName === "removeroleaward") {
            if (!interaction.guild) {
                return interaction.reply({ content: "❌ Use this command inside a server.", ephemeral: true });
            }

            const role = interaction.options.getRole("role");
            const [result] = await pool.execute(
                `DELETE FROM guild_shop_roles
                 WHERE guild_id = ? AND role_id = ?`,
                [interaction.guild.id, role.id]
            );

            await interaction.reply({
                content: result.affectedRows
                    ? `✅ Removed ${role} from this server's popcorn shop. Existing role holders keep the role.`
                    : "❌ That role isn't listed in this server's popcorn shop.",
                allowedMentions: { roles: [] }
            });
        }

        // BUY SERVER ROLE AWARD
        else if (interaction.commandName === "buyrole") {
            if (!interaction.guild) {
                return interaction.reply({ content: "❌ You can only buy server roles inside a server.", ephemeral: true });
            }

            const role = interaction.options.getRole("role");
            const [shopRows] = await pool.execute(
                `SELECT price FROM guild_shop_roles
                 WHERE guild_id = ? AND role_id = ?`,
                [interaction.guild.id, role.id]
            );

            if (!shopRows.length) {
                return interaction.reply({ content: "❌ That role isn't available in this server's shop.", ephemeral: true });
            }

            const member = await interaction.guild.members.fetch(interaction.user.id);
            if (member.roles.cache.has(role.id)) {
                return interaction.reply({ content: "ℹ️ You already own that role!", ephemeral: true });
            }

            const botMember = interaction.guild.members.me || await interaction.guild.members.fetchMe();
            if (role.managed || role.id === interaction.guild.id ||
                role.position >= botMember.roles.highest.position ||
                !botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
                return interaction.reply({
                    content: "❌ I can't award that role right now. Please ask a server administrator to check my Manage Roles permission and role position.",
                    ephemeral: true
                });
            }

            const price = Number(shopRows[0].price);
            const connection = await pool.getConnection();
            let roleGranted = false;

            try {
                await connection.beginTransaction();
                await connection.execute(
                    `INSERT IGNORE INTO wallets (user_id, balance) VALUES (?, 0)`,
                    [interaction.user.id]
                );
                const [walletRows] = await connection.execute(
                    `SELECT balance FROM wallets WHERE user_id = ? FOR UPDATE`,
                    [interaction.user.id]
                );
                const balance = Number(walletRows[0].balance);

                if (balance < price) {
                    await connection.rollback();
                    return interaction.reply({
                        content: `❌ This role costs **${price} 🍿**, but you only have **${formatPopcorn(balance)} 🍿**.`,
                        ephemeral: true
                    });
                }

                // Recheck that the role is still listed before awarding it.
                const [stillListed] = await connection.execute(
                    `SELECT role_id FROM guild_shop_roles WHERE guild_id = ? AND role_id = ?`,
                    [interaction.guild.id, role.id]
                );
                if (!stillListed.length) {
                    await connection.rollback();
                    return interaction.reply({ content: "❌ That role was just removed from the shop.", ephemeral: true });
                }

                await member.roles.add(role, "Purchased from the Brick Popcorn server shop");
                roleGranted = true;

                await connection.execute(
                    `UPDATE wallets SET balance = balance - ? WHERE user_id = ?`,
                    [price, interaction.user.id]
                );
                await connection.commit();

                await interaction.reply({
                    content: `🎉 You purchased ${role} for **${price} 🍿**! Your remaining balance is **${formatPopcorn(balance - price)} 🍿**.`,
                    allowedMentions: { roles: [] }
                });
            } catch (error) {
                await connection.rollback();
                if (roleGranted) {
                    await member.roles.remove(role, "Refunding failed Brick Popcorn role purchase").catch(() => null);
                }
                throw error;
            } finally {
                connection.release();
            }
        }

        // BUY
        else if (interaction.commandName === "buy") {
            const itemKey = interaction.options.getString("item");
            const item = SHOP_ITEMS[itemKey];

            if (!item) {
                return interaction.reply({
                    content: "❌ That shop item doesn't exist.",
                    ephemeral: true
                });
            }

            const connection = await pool.getConnection();

            try {
                await connection.beginTransaction();

                await connection.execute(
                    `INSERT IGNORE INTO shop_inventory (user_id)
                     VALUES (?)`,
                    [interaction.user.id]
                );

                const [inventoryRows] = await connection.execute(
                    `SELECT *
                     FROM shop_inventory
                     WHERE user_id = ?
                     FOR UPDATE`,
                    [interaction.user.id]
                );

                const inventory = inventoryRows[0];
                const now = Date.now();

                // Prevent replacing an active boost.
                if (
                    item.multiplier &&
                    Number(inventory.active_boost_expires_at || 0) > now
                ) {
                    await connection.rollback();

                    const expiry = Math.floor(
                        Number(inventory.active_boost_expires_at) / 1000
                    );

                    return interaction.reply({
                        content:
                            `⏳ You already have an active boost! ` +
                            `It expires <t:${expiry}:R>.`,
                        ephemeral: true
                    });
                }

                await connection.execute(
                    `INSERT IGNORE INTO wallets (user_id, balance)
                     VALUES (?, 0)`,
                    [interaction.user.id]
                );

                const [walletRows] = await connection.execute(
                    `SELECT balance
                     FROM wallets
                     WHERE user_id = ?
                     FOR UPDATE`,
                    [interaction.user.id]
                );

                const balance = Number(walletRows[0].balance);

                if (balance < item.price) {
                    await connection.rollback();

                    return interaction.reply({
                        content:
                            `❌ You need **${item.price} 🍿** to purchase ` +
                            `this item, but you only have **${formatPopcorn(balance)} 🍿**.`,
                        ephemeral: true
                    });
                }

                await connection.execute(
                    `UPDATE wallets
                     SET balance = balance - ?
                     WHERE user_id = ?`,
                    [item.price, interaction.user.id]
                );

                if (item.multiplier) {
                    await connection.execute(
                        `UPDATE shop_inventory
                         SET active_boost_multiplier = ?,
                             active_boost_expires_at = ?
                         WHERE user_id = ?`,
                        [
                            item.multiplier,
                            now + BOOST_DURATION,
                            interaction.user.id
                        ]
                    );
                } else {
                    await connection.execute(
                        `UPDATE shop_inventory
                         SET extra_daily_claims = extra_daily_claims + 1
                         WHERE user_id = ?`,
                        [interaction.user.id]
                    );
                }

                await connection.commit();

                const embed = new EmbedBuilder()
                    .setColor(0x2ECC71)
                    .setTitle("🛒 Purchase Successful!")
                    .setDescription(
                        `You purchased **${item.name}**!\n\n` +
                        `Cost: **${item.price} 🍿**\n` +
                        `Remaining balance: **${formatPopcorn(balance - item.price)} 🍿**`
                    )
                    .setFooter({ text: "Thank you for shopping!" })
                    .setTimestamp();

                if (item.multiplier) {
                    embed.addFields({
                        name: "Boost expires",
                        value: `<t:${Math.floor((now + BOOST_DURATION) / 1000)}:R>`
                    });
                } else {
                    embed.addFields({
                        name: "Extra daily claims",
                        value:
                            `${Number(inventory.extra_daily_claims) + 1}`
                    });
                }

                await interaction.reply({ embeds: [embed] });

            } catch (error) {
                await connection.rollback();
                throw error;
            } finally {
                connection.release();
            }
        }

        // INVENTORY
        else if (interaction.commandName === "inventory") {
            const [rows] = await pool.execute(
                `SELECT *
                 FROM shop_inventory
                 WHERE user_id = ?`,
                [interaction.user.id]
            );

            const inventory = rows[0] || {
                active_boost_multiplier: 1,
                active_boost_expires_at: null,
                extra_daily_claims: 0
            };

            const boostMultiplier = getActiveBoost(inventory);
            const expiry = getRemainingBoost(inventory);

            let boostDescription = "No active shop boost.";

            if (boostMultiplier > 1) {
                boostDescription =
                    `**${boostMultiplier}x Boost**\n` +
                    `Expires <t:${Math.floor(expiry / 1000)}:R>.`;
            }

            const embed = new EmbedBuilder()
                .setColor(0xF1C40F)
                .setTitle(`🍿 ${interaction.user.username}'s Inventory`)
                .addFields(
                    {
                        name: "⚡ Active Boost",
                        value: boostDescription,
                        inline: false
                    },
                    {
                        name: "🎁 Extra Daily Claims",
                        value: `**${Number(inventory.extra_daily_claims)}** available`,
                        inline: false
                    }
                )
                .setFooter({
                    text: "Use /shop to purchase more items."
                })
                .setTimestamp();

            await interaction.reply({ embeds: [embed] });
        }

        // SET CHANNEL
        else if (interaction.commandName === "setchannel") {
            if (!interaction.guild) {
                return interaction.reply({
                    content: "❌ This command can only be used in a server.",
                    ephemeral: true
                });
            }

            await pool.execute(
                `INSERT INTO guild_settings
                    (guild_id, announcement_channel_id)
                 VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE
                    announcement_channel_id = VALUES(announcement_channel_id)`,
                [interaction.guild.id, interaction.channelId]
            );

            await interaction.reply({
                content:
                    `✅ Brick Popcorn announcements will now be sent to ${interaction.channel}.\n` +
                    `Use /disablechannel to return to the original message channel.`,
                ephemeral: true
            });
        }

        // DISABLE CHANNEL
        else if (interaction.commandName === "disablechannel") {
            if (!interaction.guild) {
                return interaction.reply({
                    content: "❌ This command can only be used in a server.",
                    ephemeral: true
                });
            }

            await pool.execute(
                "DELETE FROM guild_settings WHERE guild_id = ?",
                [interaction.guild.id]
            );

            await interaction.reply({
                content:
                    "✅ Dedicated announcement channel disabled. " +
                    "Announcements will now appear where BricKernel posts.",
                ephemeral: true
            });
        }

    } catch (error) {
        console.error("❌ Command error:", error);

        const response = {
            content: "❌ Something went wrong while processing your command.",
            ephemeral: true
        };

        if (interaction.replied || interaction.deferred) {
            await interaction.followUp(response).catch(() => {});
        } else {
            await interaction.reply(response).catch(() => {});
        }
    }
});

// FIRST POPPER REACTION SYSTEM
client.on("messageReactionAdd", async (reaction, user) => {
    try {
        if (user.bot) return;

        if (reaction.partial) {
            await reaction.fetch();
        }

        if (reaction.message.partial) {
            await reaction.message.fetch();
        }

        const message = reaction.message;

        if (!message.guild) return;
        if (!message.author) return;
        if (message.author.id !== BRICKKERNEL_ID) return;
        if (reaction.emoji.name !== "🍿") return;
        if (user.id === BRICKKERNEL_ID) return;

        const connection = await pool.getConnection();

        let resultData = null;

        try {
            await connection.beginTransaction();

            const [insertResult] = await connection.execute(
                `INSERT IGNORE INTO processed_messages
                    (message_id, guild_id, winner_id, channel_id, created_at)
                 VALUES (?, ?, ?, ?, ?)`,
                [
                    message.id,
                    message.guild.id,
                    user.id,
                    message.channelId,
                    Date.now()
                ]
            );

            if (insertResult.affectedRows === 0) {
                await connection.rollback();
                return;
            }

            // Lock global competition state.
            const [stateRows] = await connection.execute(
                `SELECT current_winner_id, consecutive_wins
                 FROM first_popper_state
                 WHERE id = 1
                 FOR UPDATE`
            );

            const state = stateRows[0];

            const wins = state.current_winner_id === user.id
                ? Number(state.consecutive_wins) + 1
                : 1;

            const popperMultiplier = getMultiplier(wins);

            await connection.execute(
                `INSERT IGNORE INTO shop_inventory (user_id)
                 VALUES (?)`,
                [user.id]
            );

            const [inventoryRows] = await connection.execute(
                `SELECT *
                 FROM shop_inventory
                 WHERE user_id = ?
                 FOR UPDATE`,
                [user.id]
            );

            const inventory = inventoryRows[0];
            const boostMultiplier = getActiveBoost(inventory);

            const totalMultiplier =
                popperMultiplier * boostMultiplier;

            const reward = REACTION_REWARD * totalMultiplier;

            await connection.execute(
                `UPDATE first_popper_state
                 SET current_winner_id = ?,
                     consecutive_wins = ?
                 WHERE id = 1`,
                [user.id, wins]
            );

            await connection.execute(
                `INSERT INTO wallets (user_id, balance)
                 VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE
                    balance = balance + VALUES(balance)`,
                [user.id, reward]
            );

            await connection.commit();

            resultData = {
                wins,
                popperMultiplier,
                boostMultiplier,
                totalMultiplier,
                reward
            };

        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }

        if (!resultData) return;

        const [walletRows] = await pool.execute(
            "SELECT balance FROM wallets WHERE user_id = ?",
            [user.id]
        );

        const balance = formatPopcorn(walletRows[0].balance);

        const [settings] = await pool.execute(
            `SELECT announcement_channel_id
             FROM guild_settings
             WHERE guild_id = ?`,
            [message.guild.id]
        );

        let announcementChannel = message.channel;

        if (settings.length) {
            const configuredChannel = await client.channels
                .fetch(settings[0].announcement_channel_id)
                .catch(() => null);

            if (
                configuredChannel &&
                configuredChannel.isTextBased() &&
                configuredChannel.guildId === message.guild.id
            ) {
                announcementChannel = configuredChannel;
            }
        }

        const embed = new EmbedBuilder()
            .setColor(0xF1C40F)
            .setTitle("🍿 First Popper!")
            .setDescription(
                `Congratulations ${user}!\n\n` +
                `You were the first to react to [BricKernel's message](${message.url})!\n\n` +
                `**Base reward:** ${REACTION_REWARD} 🍿\n` +
                `**First Popper multiplier:** ${resultData.popperMultiplier}x\n` +
                `**Shop boost:** ${resultData.boostMultiplier}x\n` +
                `**Total multiplier:** ${resultData.totalMultiplier}x\n` +
                `**You earned:** ${formatPopcorn(resultData.reward)} 🍿\n` +
                `**Consecutive wins:** ${resultData.wins}\n` +
                `**New balance:** ${balance} 🍿`
            )
            .setFooter({ text: "Brick Popcorn" })
            .setTimestamp();

        await announcementChannel.send({ embeds: [embed] });

        console.log(
            `🍿 ${user.tag} earned ${resultData.reward} popcorn ` +
            `at ${resultData.totalMultiplier}x total multiplier.`
        );

    } catch (error) {
        console.error("❌ Reaction reward error:", error);
    }
});

startBot();