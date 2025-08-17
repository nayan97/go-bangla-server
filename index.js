// Import Express
const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");

const Stripe = require("stripe");
const admin = require("firebase-admin");

const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;
const stripe = Stripe(process.env.PAYMENT_STRIPE_KEY);

app.use(cors());
app.use(express.json());

const decodedKey = Buffer.from(process.env.FB_SERVICE_KEY, "base64").toString(
  "utf8"
);
const serviceAccount = JSON.parse(decodedKey);

// const serviceAccount = require("./gobangla-firebase-adminsdk.json");
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.2ossgvg.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

// Create a MongoClient with a MongoClientOptions object to set the Stable API version
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    // Connect the client to the server	(optional starting in v4.7)
    // await client.connect();

    const usersCollection = client.db("gobangla").collection("users");
    const packagesCollection = client.db("gobangla").collection("packages");
    const guidesCollection = client.db("gobangla").collection("guides");
    const bookingsCollection = client.db("gobangla").collection("bookings");
    const paymentsCollection = client.db("gobangla").collection("payment");
    const storyCollection = client.db("gobangla").collection("storys");
    const subscriberCollection = client.db("gobangla").collection("subscriber");

    // custom middlewares

    const verifyFBToken = async (req, res, next) => {
      console.log("header in middleware", req.headers);

      const authHeader = req.headers.authorization;

      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res
          .status(401)
          .json({ error: "Unauthorized: No token provided" });
      }

      const token = authHeader.split(" ")[1];

      try {
        const decodedToken = await admin.auth().verifyIdToken(token);
        req.user = decodedToken; // attach user info to request
        next(); // proceed to next middleware or route
      } catch (error) {
        console.error("Error verifying Firebase token:", error);
        return res.status(403).json({ error: "Forbidden: Invalid token" });
      }
    };

    // --------------------------- admin apis---------------------------------//

    // Assume you're using these collections:
    // paymentsCollection, usersCollection, packagesCollection, storiesCollection

    app.get("/api/admin-stats", verifyFBToken, async (req, res) => {
      try {
        const totalPaymentResult = await paymentsCollection
          .aggregate([{ $group: { _id: null, total: { $sum: "$amount" } } }])
          .toArray();
        const totalPayment = totalPaymentResult[0]?.total || 0;

        const totalGuides = await usersCollection.countDocuments({
          role: "guide",
        });
        const totalClients = await usersCollection.countDocuments({
          role: "user",
        });
        const totalPackages = await packagesCollection.estimatedDocumentCount();
        const totalStories = await storyCollection.estimatedDocumentCount();

        res.send({
          totalPayment,
          totalGuides,
          totalClients,
          totalPackages,
          totalStories,
        });
      } catch (error) {
        console.error(error);
        res.status(500).send({ error: "Something went wrong" });
      }
    });

    // POST /api/packages
    app.post("/api/packages", async (req, res) => {
      const {
        title,
        about,
        price,
        type,
        guideIds = [],
        images = [],
        faqs = [],
      } = req.body;

      try {
        const newPackage = {
          title,
          about,
          type,
          price,
          images,
          guideIds,
          faqs,
          createdAt: new Date(),
        };

        const result = await packagesCollection.insertOne(newPackage);
        res.send({ success: true, data: result.insertedId });
      } catch (error) {
        res.status(500).send({ success: false, error: error.message });
      }
    });

    // GET: user role (and createdAt) by e‑mail
    app.get("/users/:email/role", async (req, res) => {
      try {
        const { email } = req.params;

        if (!email) {
          return res.status(400).json({ message: "Email is required" });
        }

        const user = await usersCollection.findOne({ email });

        if (!user) {
          return res.status(404).json({ message: "User not found" });
        }

        return res.json({
          role: user.role,
          created_at: user.created_at, // send date so the UI can show it
          name: user.name, // (optional) anything else you need
        });
      } catch (err) {
        console.error("GET /users/:email/role failed:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // --------------------------- Booking apis---------------------------------//

    app.post("/api/bookings", async (req, res) => {
      const {
        packageName,
        touristName,
        touristEmail,
        touristImage,
        price,
        tourDate,
        tourGuide,
        status = "pending",
      } = req.body;

      try {
        const doc = {
          packageName,
          touristName,
          touristEmail,
          touristImage,
          price,
          tourDate: new Date(tourDate),
          tourGuide, // could be guide ID or name
          status,
          createdAt: new Date(),
        };
        const result = await bookingsCollection.insertOne(doc);
        res.send({ success: true, data: result.insertedId });
      } catch (err) {
        res.status(500).send({ success: false, error: err.message });
      }
    });

    //stripe apis
    app.post("/api/create-payment-intent", async (req, res) => {
      const amounts = req.body.amount;
      try {
        const paymentIntent = await stripe.paymentIntents.create({
          amount: amounts, // amount in cents
          currency: "usd",
          payment_method_types: ["card"],
        });
        res.json({ clientSecret: paymentIntent.client_secret });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    //payments apis
    app.post("/api/payment-success", async (req, res) => {
      const { bookingsId, amount, user, transactionId, paymentMethod } =
        req.body;

      if (!bookingsId || !user || !amount) {
        return res.status(400).json({ message: "Missing required fields" });
      }

      try {
        // 1️⃣ Update parcel paymentStatus to "paid"
        const updateResult = await bookingsCollection.updateOne(
          { _id: new ObjectId(bookingsId) },
          { $set: { status: "in-review" } }
        );

        // 2️⃣ Insert into payment history
        const payment = {
          bookingId: new ObjectId(bookingsId),
          user, // { uid, name, email }
          amount: parseFloat(amount), // Convert amount to a number
          transactionId,
          paymentMethod, // Optional
          createdAt: new Date().toISOString(),
        };

        await paymentsCollection.insertOne(payment);

        res
          .status(200)
          .json({ message: "Payment recorded and parcel updated." });
      } catch (error) {
        console.error("Payment success handling error:", error);
        res.status(500).json({ message: "Server error" });
      }
    });

    // GET bookings for a specific data by id

    app.get("/api/bookings/:id", async (req, res) => {
      const { id } = req.params;

      if (!ObjectId.isValid(id)) {
        return res.status(400).json({ message: "Invalid booking ID" });
      }

      try {
        const booking = await bookingsCollection.findOne({
          _id: new ObjectId(id),
        });

        if (!booking) {
          return res.status(404).json({ message: "booking not found" });
        }

        res.status(200).json(booking);
      } catch (error) {
        console.error("Error fetching booking:", error);
        res.status(500).json({ message: "Failed to fetch booking" });
      }
    });

    // GET bookings for a specific user by email
    app.get("/api/bookings/user/:email", async (req, res) => {
      try {
        const list = await bookingsCollection
          .find({ touristEmail: req.params.email })
          .toArray();
        res.send({ success: true, data: list });
      } catch (err) {
        res.status(500).send({ success: false, error: err.message });
      }
    });

    app.delete("/api/booking/:id", async (req, res) => {
      const id = req.params.id;

      if (!ObjectId.isValid(id)) {
        return res.status(400).json({ message: "Invalid booking ID" });
      }

      try {
        const result = await bookingsCollection.deleteOne({
          _id: new ObjectId(id),
        });

        if (result.deletedCount === 0) {
          return res.status(404).json({ message: "booking not found" });
        }

        res.status(200).json({ message: "booking deleted successfully" });
      } catch (error) {
        console.error("Error deleting booking:", error);
        res.status(500).json({ message: "Failed to delete booking" });
      }
    });

    // --------------------------- users apis---------------------------------//

    app.post("/api/users", async (req, res) => {
      const userProfile = req.body;
      const userEmail = userProfile.email;

      try {
        // Check if user already exists by email
        const existingUser = await usersCollection.findOne({
          email: userEmail,
        });

        if (existingUser) {
          return res.status(409).send({ message: "User already exists" });
        }

        // Insert new user if not exists
        const result = await usersCollection.insertOne(userProfile);
        res.status(201).send(result);
      } catch (error) {
        console.error("❌ Error inserting user:", error);
        res.status(500).send({ error: "Internal Server Error" });
      }
    });

    // GET: Search users by partial email (case-insensitive)
    app.get("/users/search", async (req, res) => {
      const email = req.query.email;
      if (!email) return res.status(400).json({ error: "Email is required" });

      try {
        const regex = new RegExp(email, "i"); // case-insensitive
        const users = await usersCollection
          .find({ email: { $regex: regex } })
          .toArray();

        if (!users.length)
          return res.status(404).json({ error: "No users found" });

        res.json(users);
        console.log("users:", users);
      } catch (error) {
        console.error("Search error:", error);
        res.status(500).json({ error: "Internal server error" });
      }
    });

    // Get user by email
    app.get("/api/users/email/:email", async (req, res) => {
      try {
        const email = req.params.email;
        const user = await usersCollection.findOne({ email });

        if (user) {
          res.status(200).json(user);
        } else {
          res.status(404).json({ message: "User not found" });
        }
      } catch (err) {
        res
          .status(500)
          .json({ message: "Failed to fetch user", error: err.message });
      }
    });
    // /api/users?email=someone@email.com
    app.get("/api/users", async (req, res) => {
      const email = req.query.email;
      if (!email) return res.status(400).json({ message: "Email is required" });

      try {
        const user = await usersCollection.findOne({ email });
        if (user) {
          return res.status(200).json(user);
        } else {
          return res.status(404).json({ message: "User not found" });
        }
      } catch (error) {
        console.error("GET /api/users error:", error.message);
        return res.status(500).json({ message: "Internal error" });
      }
    });

    // PUT: Update user profile
    app.put("/api/users/:email", async (req, res) => {
      const email = req.params.email;
      const { displayName, photoURL } = req.body;

      try {
        const result = await usersCollection.updateOne(
          { email },
          { $set: { displayName, photoURL } }
        );
        res.send({ success: true, updated: result.modifiedCount > 0 });
      } catch (error) {
        console.error(error);
        res.status(500).send({ success: false, error: "Update failed" });
      }
    });

    // Patch (partial update) user by ID
    app.patch("/api/users/:id", async (req, res) => {
      try {
        const userId = req.params.id;
        const updateFields = req.body;

        const result = await usersCollection.updateOne(
          { _id: new ObjectId(userId) },
          { $set: updateFields }
        );

        if (result.modifiedCount > 0) {
          res.status(200).json({ message: "User updated successfully" });
        } else {
          res.status(404).json({ message: "User not found or no change" });
        }
      } catch (err) {
        res
          .status(500)
          .json({ message: "Failed to update user", error: err.message });
      }
    });

    // PATCH: Make user admin
    app.patch("/users/make-admin/:email", async (req, res) => {
      const email = req.params.email;
      const result = await usersCollection.updateOne(
        { email },
        { $set: { role: "admin" } }
      );
      res.json(result);
    });

    // PATCH: Remove user from admin
    app.patch("/users/remove-admin/:email", async (req, res) => {
      const email = req.params.email;
      const result = await usersCollection.updateOne(
        { email },
        { $set: { role: "user" } }
      );
      res.json(result);
    });

    // --------------------------- packages apis---------------------------------//

    app.get("/api/packages/random", async (req, res) => {
      try {
        const result = await packagesCollection
          .aggregate([{ $sample: { size: 3 } }])
          .toArray();
        res.json(result);
      } catch (error) {
        res.status(500).json({ error: "Failed to fetch packages" });
      }
    });

    app.get("/api/packages", async (req, res) => {
      try {
        const packages = await packagesCollection
          .find()
          .sort({ createdAt: -1 }) // latest first
          .toArray();

        res.send({ success: true, data: packages });
      } catch (err) {
        console.error("Failed to get packages:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    /* ---------- GET /packages/:id ---------- */
    app.get("/api/packagesby/:id", async (req, res) => {
      const { id } = req.params;

      // 1) guard against bad ObjectId
      if (!ObjectId.isValid(id))
        return res.status(400).json({ error: "Invalid package id" });

      // 2) find the document
      const pkg = await packagesCollection.findOne({ _id: new ObjectId(id) });

      // 3) 404 if not found
      if (!pkg) return res.status(404).json({ error: "Package not found" });

      // 4) success
      res.json(pkg);
    });

    // ✅ PATCH: Hybrid update for package or story
    app.patch("/api/packages/:id", async (req, res) => {
      const id = req.params.id;
      const {
        title,
        about,
        type,
        price,
        guideIds,
        faqs,
        setImages = null, // Full image replacement (optional)
        newImages = [], // Add images (optional)
        removeImage = null, // Remove one image (optional)
      } = req.body;

      const updateDoc = {};

      // Full field updates
      const setFields = {};
      if (title) setFields.title = title;
      if (about) setFields.about = about;
      if (type) setFields.type = type;
      if (price) setFields.price = price;
      if (guideIds) setFields.guideIds = guideIds;

      if (faqs) setFields.faqs = faqs;
      if (setImages) setFields.images = setImages;

      if (Object.keys(setFields).length > 0) {
        updateDoc.$set = setFields;
      }

      // Incremental updates
      if (newImages.length > 0) {
        updateDoc.$push = { images: { $each: newImages } };
      }

      if (removeImage) {
        updateDoc.$pull = { images: removeImage };
      }

      try {
        const result = await packagesCollection.updateOne(
          { _id: new ObjectId(id) },
          updateDoc
        );

        res.send({
          success: true,
          modifiedCount: result.modifiedCount,
          message:
            result.modifiedCount > 0
              ? "Package updated successfully."
              : "No changes made.",
        });
      } catch (error) {
        res.status(500).send({ success: false, error: error.message });
      }
    });

    // 6️⃣ DELETE: Delete package
    app.delete("/api/packages/:id", async (req, res) => {
      const id = req.params.id;

      try {
        const result = await packagesCollection.deleteOne({
          _id: new ObjectId(id),
        });

        if (result.deletedCount === 1) {
          res.send({ success: true, message: "Package deleted successfully." });
        } else {
          res
            .status(404)
            .send({ success: false, message: "Package not found." });
        }
      } catch (error) {
        res.status(500).send({ success: false, error: error.message });
      }
    });

    app.get("/api/bookings/count/:email", async (req, res) => {
      const email = req.params.email;
      try {
        const count = await bookingsCollection.countDocuments({
          touristEmail: email,
        });
        res.send({ success: true, count });
      } catch (error) {
        console.error("Error getting booking count:", error);
        res.status(500).send({ success: false, error: "Server error" });
      }
    });

    // --------------------------- guide apis---------------------------------//

    app.get("/api/guides", async (req, res) => {
      try {
        const guides = await guidesCollection.find().toArray();
        res.send(guides);
      } catch (error) {
        res.status(500).send({ message: "Error fetching guides", error });
      }
    });

    app.get("/api/guides/random", async (req, res) => {
      try {
        const result = await guidesCollection
          .aggregate([{ $sample: { size: 6 } }])
          .toArray();

        res.json(result);
      } catch (error) {
        res.status(500).json({ message: "Error fetching random guides" });
      }
    });

    // guide apis

    app.post("/api/guide/apply", async (req, res) => {
      try {
        const guide = req.body;

        const result = await guidesCollection.insertOne(guide);
        res.send({ insertedId: result.insertedId });
      } catch (err) {
        console.error("Insert error:", err);
        res.status(500).send({ error: "Server error" });
      }
    });

    app.get("/api/guides/pending", async (req, res) => {
      try {
        const pendingGuides = await guidesCollection
          .find({ status: "pending" })
          .toArray();
        res.status(200).json(pendingGuides);
      } catch (error) {
        console.error("Error fetching pending guides:", error);
        res.status(500).json({ error: "Internal Server Error" });
      }
    });

    // pending status change

    app.patch("/api/guides/:id/approve", async (req, res) => {
      const { id } = req.params;

      try {
        // 1. Find the guide by ID
        const guide = await guidesCollection.findOne({ _id: new ObjectId(id) });

        if (!guide) {
          return res.status(404).json({ message: "Guide not found" });
        }

        const guideEmail = guide.email;

        // 2. Update guide status to 'active'
        const guideUpdate = await guidesCollection.updateOne(
          { _id: new ObjectId(id) },
          { $set: { status: "active" } }
        );

        // 3. Update user role to 'guide' based on email
        const userUpdate = await usersCollection.updateOne(
          { email: guideEmail },
          { $set: { role: "guide" } }
        );

        res.json({
          message: "Guide approved and user promoted to guide role",
          guideUpdateMatched: guideUpdate.matchedCount,
          userUpdateMatched: userUpdate.matchedCount,
        });
      } catch (err) {
        console.error("Approve error:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // DELETE: Remove a guide by ID
    app.delete("/api/guides/:id", async (req, res) => {
      const { id } = req.params;

      try {
        // Validate ID format
        if (!ObjectId.isValid(id)) {
          return res.status(400).json({ message: "Invalid guide ID" });
        }

        const result = await guidesCollection.deleteOne({
          _id: new ObjectId(id),
        });

        if (result.deletedCount === 0) {
          return res.status(404).json({ message: "Guide not found" });
        }

        res.status(200).json({
          message: "Guide deleted successfully",
          deletedCount: result.deletedCount,
        });
      } catch (err) {
        console.error("Error deleting guide:", err);
        res.status(500).json({ message: "Internal server error" });
      }
    });

    // guide dashboard apis

    app.get("/api/assigned-tours/:guideId", async (req, res) => {
      const { guideId } = req.params;
      const result = await bookingsCollection
        .find({ tourGuide: guideId })
        .toArray();
      res.send(result);
    });

    app.patch("/api/assigned-tours/:tourId/accept", async (req, res) => {
      const { tourId } = req.params;
      const result = await bookingsCollection.updateOne(
        { _id: new ObjectId(tourId) },
        { $set: { status: "accepted" } }
      );
      res.send(result);
    });

    app.patch("/api/assigned-tours/:tourId/reject", async (req, res) => {
      const { tourId } = req.params;
      const result = await bookingsCollection.updateOne(
        { _id: new ObjectId(tourId) },
        { $set: { status: "rejected" } }
      );
      res.send(result);
    });

    // --------------------------- guide profile api apis---------------------------------//

    // Get guide by email
    app.get("/guides/:email", async (req, res) => {
      const email = req.params.email;
      const guide = await guidesCollection.findOne({ email });
      res.send(guide);
    });

    // // Get stories by email
    // app.get("/stories/byemail", async (req, res) => {
    //   const email = req.query.email;
    //   const stories = await storyCollection.find({ email }).toArray();
    //   res.send(stories);
    // });

    // --------------------------- stories apis---------------------------------//

    // GET: 4 Random Tourist Stories
    app.get("/api/stories/random", async (req, res) => {
      try {
        const randomStories = await storyCollection
          .aggregate([
            { $sample: { size: 4 } }, // Randomly select 4 documents
          ])
          .toArray();

        res.send({ success: true, data: randomStories });
      } catch (error) {
        console.error("Error fetching random stories:", error);
        res
          .status(500)
          .send({ success: false, error: "Internal server error" });
      }
    });

    // 0  show all story
    app.get("/api/stories", async (req, res) => {
      try {
        const stories = await storyCollection.find().toArray();
        res.send({ success: true, data: stories });
      } catch (error) {
        console.error("Error fetching stories:", error);
        res.status(500).send({ success: false, error: error.message });
      }
    });

    // POST: Add new story

    // 1️⃣ POST: Create new story
    app.post("/api/stories", async (req, res) => {
      const { title, content, imageUrls, email } = req.body;

      try {
        const newStory = {
          title,
          content,
          imageUrls,
          email,
          createdAt: new Date(),
        };

        const result = await storyCollection.insertOne(newStory);
        res.send({ success: true, data: result.insertedId });
      } catch (error) {
        console.error("Error adding story:", error);
        res.status(500).send({ success: false, error: error.message });
      }
    });

    // 2️⃣ GET: All stories or filtered by email (using query param)
    app.get("/api/stories", async (req, res) => {
      const { email } = req.query;

      try {
        const query = email ? { email: email } : {};
        const stories = await storyCollection.find(query).toArray();
        res.send({ success: true, data: stories });
      } catch (error) {
        res.status(500).send({ success: false, error: error.message });
      }
    });

    // 3️⃣ GET: Story by ID (this must come before /:email if both use /:param)
    app.get("/api/stories/id/:id", async (req, res) => {
      const { id } = req.params;

      try {
        const story = await storyCollection.findOne({ _id: new ObjectId(id) });

        if (!story) {
          return res
            .status(404)
            .send({ success: false, message: "Story not found" });
        }

        res.send(story);
      } catch (error) {
        res.status(500).send({ success: false, error: error.message });
      }
    });

    // 4️⃣ GET: Stories by email (moved to /by-email/:email to avoid conflict)
    app.get("/api/stories/by-email/:email", async (req, res) => {
      try {
        const list = await storyCollection
          .find({ email: req.params.email })
          .toArray();
        res.send({ success: true, data: list });
      } catch (err) {
        res.status(500).send({ success: false, error: err.message });
      }
    });

    // 5️⃣ PATCH: Update story (set/push/pull)
    app.patch("/api/stories/:id", async (req, res) => {
      const id = req.params.id;
      const { title, content, newImages = [], removeImage = null } = req.body;

      const updateDoc = {
        ...(title || content ? { $set: {} } : {}),
        ...(newImages.length > 0
          ? { $push: { imageUrls: { $each: newImages } } }
          : {}),
        ...(removeImage ? { $pull: { imageUrls: removeImage } } : {}),
      };

      if (title) updateDoc.$set.title = title;
      if (content) updateDoc.$set.content = content;

      try {
        const result = await storyCollection.updateOne(
          { _id: new ObjectId(id) },
          updateDoc
        );
        res.send({ success: true, modifiedCount: result.modifiedCount });
      } catch (error) {
        res.status(500).send({ success: false, error: error.message });
      }
    });

    // 6️⃣ DELETE: Delete story
    app.delete("/api/stories/:id", async (req, res) => {
      const id = req.params.id;

      try {
        const result = await storyCollection.deleteOne({
          _id: new ObjectId(id),
        });
        res.send({ success: true, deletedCount: result.deletedCount });
      } catch (error) {
        res.status(500).send({ success: false, error: error.message });
      }
    });



    // newsletter api

app.post("/api/newsletter", async (req, res) => {
  const { email } = req.body;

  try {
    if (!email) {
      return res.status(400).send({ success: false, error: "Email is required" });
    }

    // check duplicate
    const existing = await subscriberCollection.findOne({ email });
    if (existing) {
      return res.status(409).send({ success: false, error: "Email already subscribed" });
    }

    const newSubscriber = {
      email,
      subscribedAt: new Date(),
    };

    const result = await subscriberCollection.insertOne(newSubscriber);
    res.send({ success: true, data: result.insertedId });
  } catch (error) {
    console.error("Error adding subscriber:", error);
    res.status(500).send({ success: false, error: error.message });
  }
});


    // Send a ping to confirm a successful connection
    // await client.db("admin").command({ ping: 1 });
    // console.log(
    //   "Pinged your deployment. You successfully connected to MongoDB!"
    // );
  } finally {
    // Ensures that the client will close when you finish/error
    // await client.close();
  }
}
run().catch(console.dir);

// Root route
app.get("/", (req, res) => {
  res.send(`
    <html>
      <head>
        <title>My Express App</title>
      </head>
      <body>
        <h1>Hello from Express!</h1>
        <p>This is a simple one-page Express.js app.</p>
      </body>
    </html>
  `);
});

// Start server
app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
